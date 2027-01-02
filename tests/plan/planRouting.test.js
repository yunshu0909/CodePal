/* @vitest-environment node */
/** 3.0.0 渠道归属、套餐清单、按渠道归套餐的周期查询。 @module tests/plan/planRouting */
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { providerFamily, channelOf, routeRecord, routeRecords, sourcesOfPlan } = require('../../electron/services/plan/planRouting')
const { createPlanCatalogService, defaultCatalog, TEMPLATES, SOURCE_IDS } = require('../../electron/services/plan/planCatalogService')
const { createPlanDailySummaryService } = require('../../electron/services/plan/planDailySummaryService')
const { createUnassignedQuery, aggregatePlanCosts } = require('../../electron/services/plan/planUsageService')

const plan = (id, templateId) => ({ id, templateId, name: TEMPLATES[templateId].name, currency: TEMPLATES[templateId].currency, routes: structuredClone(TEMPLATES[templateId].routes) })
const rec = (source, model, extra = {}) => ({ source, model, input: 1000, output: 100, cacheRead: 0, cacheCreate: 0, timestamp: '2026-12-18T02:00:00.000Z', ...extra })

describe('渠道识别', () => {
  it('认识的供应商标识归到家族；不认识的原样保留，不按子串并进别家（Astra 1-6）', () => {
    expect(providerFamily('deepseek-official')).toBe('deepseek')
    expect(providerFamily('baiduqianfan')).toBe('baiduqianfan')
    expect(providerFamily('zhipu-coding-plan')).toBe('zhipu')
    expect(providerFamily('ZAI')).toBe('zhipu')
    expect(providerFamily('dashscope')).toBe('bailian')
    expect(providerFamily('openrouter')).toBe('openrouter')
    expect(providerFamily('openai-partner')).toBe('openai-partner')
  })
  it('没带供应商时按模型名推断；Claude 显示名、带前缀的模型名都认得', () => {
    const ch = (r) => { const c = channelOf(r); return { source: c.source, provider: c.provider } }
    expect(ch(rec('claude', 'Claude Sonnet 5.5'))).toEqual({ source: 'claude', provider: 'anthropic' })
    expect(ch(rec('claude', 'glm-5.3'))).toEqual({ source: 'claude', provider: 'zhipu' })
    expect(ch(rec('dsh', 'baiduqianfan/deepseek-v4.1-flash-1214'))).toEqual({ source: 'dsh', provider: 'baiduqianfan' })
    expect(ch(rec('codex', 'gpt-6-astra'))).toEqual({ source: 'codex', provider: 'openai' })
    expect(ch(rec('agy', 'claude-opus-5-5', { provider: 'google' }))).toEqual({ source: 'agy', provider: 'google' })
    expect(ch(rec('kimi', 'kimi-for-coding'))).toEqual({ source: 'kimi', provider: 'moonshot' })
    expect(ch(rec('zcode', 'deepseek-v4-pro', { provider: 'baiduqianfan' }))).toEqual({ source: 'zcode', provider: 'baiduqianfan' })
    expect(channelOf(rec('zcode', 'glm-5.3', { provider: 'zhipu-api' }))).toMatchObject({ provider: 'zhipu', raw: 'zhipu-api', inferred: false })
  })
})

describe('归到套餐', () => {
  const plans = [plan('claude', 'claude'), plan('codex', 'codex'), plan('p-zhipu0001', 'zhipu'), plan('p-google001', 'google')]
  it('升级前两张卡的口径不变：Claude 卡只要 Claude Code 里的 Claude 模型，Codex 卡只要 Codex 里的 OpenAI', () => {
    expect(routeRecord(rec('claude', 'claude-opus-5-5'), plans).planId).toBe('claude')
    expect(routeRecord(rec('codex', 'gpt-6-astra'), plans).planId).toBe('codex')
    expect(routeRecord(rec('codex', 'gpt-6-astra', { provider: 'openai' }), plans).planId).toBe('codex')
    // agy 里用的 Claude 模型走 Google 的订阅，不进 Claude 卡
    expect(routeRecord(rec('agy', 'claude-opus-5-5', { provider: 'google' }), plans).planId).toBe('p-google001')
  })
  it('国内套餐按供应商归，不管从哪个工具来', () => {
    expect(routeRecord(rec('claude', 'glm-5.3'), plans).planId).toBe('p-zhipu0001')
    expect(routeRecord(rec('zcode', 'glm-5.3', { provider: 'zhipu-coding-plan' }), plans).planId).toBe('p-zhipu0001')
  })
  it('没有套餐要的进「未归套餐」', () => {
    expect(routeRecord(rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }), plans).status).toBe('unassigned')
  })
  it('CodePal 后台调用分不清按量和套餐：默认一律待确认（不计入按量）；规则点名 codepal 才归（Astra 1-5）', () => {
    expect(routeRecord(rec('codepal', 'glm-5.3'), plans).status).toBe('ambiguous')
    expect(routeRecord(rec('codepal', 'MiniMax-M3'), plans).status).toBe('ambiguous')
    const named = plans.map((p) => (p.id === 'p-zhipu0001' ? { ...p, routes: [...p.routes, { source: 'codepal', provider: 'zhipu' }] } : p))
    expect(routeRecord(rec('codepal', 'glm-5.3'), named).planId).toBe('p-zhipu0001')
  })
  it('两个套餐一样具体地要同一条 → 待确认；更具体的规则赢', () => {
    const two = [...plans, plan('p-zhipu0002', 'zhipu')]
    expect(routeRecord(rec('claude', 'glm-5.3'), two).status).toBe('ambiguous')
    two[4].routes = [{ source: 'claude', provider: 'zhipu' }]
    expect(routeRecord(rec('claude', 'glm-5.3'), two).planId).toBe('p-zhipu0002')
    expect(routeRecord(rec('zcode', 'glm-5.3', { provider: 'zhipu' }), two).planId).toBe('p-zhipu0001')
  })
  it('没带供应商的 dsh 旧记录分不出官方还是千帆 → 待确认；点名 dsh 的规则才归（Astra 1-5）', () => {
    const ds = [...plans, plan('p-deepseek01', 'deepseek')]
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro'), ds).status).toBe('ambiguous')
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro', { provider: 'deepseek-official' }), ds).planId).toBe('p-deepseek01')
    ds[4].routes.push({ source: 'dsh', provider: 'deepseek' })
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro'), ds).planId).toBe('p-deepseek01')
  })
  it('规则写具体供应商标识只精确匹配；写家族名才按家族（Astra 1-6）', () => {
    const specific = [{ id: 'p-zplan00001', routes: [{ source: 'zcode', provider: 'zhipu-coding-plan' }] }]
    expect(routeRecord(rec('zcode', 'glm-5.3', { provider: 'zhipu-coding-plan' }), specific).planId).toBe('p-zplan00001')
    expect(routeRecord(rec('zcode', 'glm-5.3', { provider: 'zhipu-api' }), specific).status).toBe('unassigned')
    // 自定义 Codex 供应商不会自动进官方 Codex 卡
    expect(routeRecord(rec('codex', 'gpt-6-astra', { provider: 'openai-partner' }), plans).status).toBe('unassigned')
  })
  it('模型前缀和 Claude 显示名用同一套归一再比（Astra 1-7）', () => {
    const p = [{ id: 'p-sonnet0001', routes: [{ source: 'claude', modelPrefix: 'claude-sonnet' }] }]
    expect(routeRecord(rec('claude', 'Claude Sonnet 5.5'), p).planId).toBe('p-sonnet0001')
    expect(routeRecord(rec('claude', 'Claude Opus 5.5'), p).status).toBe('unassigned')
  })
  it('手动指定压过同级冲突（Astra 1-8）', () => {
    const two = [plan('codex', 'codex'), { ...plan('p-codex0002', 'codex'), routes: [{ source: 'codex', provider: 'openai' }] }]
    expect(routeRecord(rec('codex', 'gpt-6-astra'), two).status).toBe('ambiguous')
    two[1].routes.push({ source: 'codex', provider: 'openai', pinned: true })
    expect(routeRecord(rec('codex', 'gpt-6-astra'), two).planId).toBe('p-codex0002')
  })
  it('routeRecords 分三堆并标上渠道（有原始供应商标识时渠道用它）', () => {
    const out = routeRecords([rec('claude', 'claude-opus-5-5'), rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }), rec('codepal', 'glm-5.3')], plans)
    expect(out.byPlan.get('claude')).toHaveLength(1)
    expect(out.byPlan.get('claude')[0].channel).toBe('claude:anthropic')
    expect(out.unassigned.map((r) => r.channel)).toEqual(['dsh:deepseek-official'])
    expect(out.ambiguous.map((r) => r.channel)).toEqual(['codepal:zhipu'])
  })
  it('sourcesOfPlan：没写来源的规则覆盖所有来源，但不含 codepal', () => {
    expect(sourcesOfPlan(plan('claude', 'claude'), SOURCE_IDS)).toEqual(['claude'])
    const zh = sourcesOfPlan(plan('p-zhipu0001', 'zhipu'), SOURCE_IDS)
    expect(zh).toContain('zcode')
    expect(zh).not.toContain('codepal')
  })
})

describe('套餐清单', () => {
  const memoryStore = (initial) => {
    const data = new Map(initial ? [['planCatalogV1', initial]] : [])
    return { get: (k) => structuredClone(data.get(k)), set: async (k, v) => data.set(k, structuredClone(v)), data }
  }
  it('没存过就是升级前的两张卡，id 不变', () => {
    const c = createPlanCatalogService({ store: memoryStore() })
    expect(c.list().plans.map((p) => p.id)).toEqual(['claude', 'codex'])
    expect(c.list()).toEqual(defaultCatalog())
  })
  it('加国内套餐：币种默认人民币、带默认渠道；删掉再加回 Claude 用回原 id', async () => {
    let n = 0
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => `p-test000${++n}` })
    const added = await c.add({ templateId: 'zhipu' })
    expect(added.plans.at(-1)).toMatchObject({ id: 'p-test0001', currency: 'CNY', routes: [{ provider: 'zhipu' }] })
    await c.remove('claude')
    expect(c.has('claude')).toBe(false)
    expect((await c.add({ templateId: 'claude' })).plans.at(-1).id).toBe('claude')
  })
  it('改渠道只收认识的字段；坏规则整次拒绝', async () => {
    const c = createPlanCatalogService({ store: memoryStore() })
    await c.update('claude', { routes: [{ source: 'claude', provider: 'Anthropic' }, { source: 'codepal', provider: 'zhipu' }] })
    expect(c.list().plans[0].routes).toEqual([{ source: 'claude', provider: 'anthropic' }, { source: 'codepal', provider: 'zhipu' }])
    await expect(c.update('claude', { routes: [{ source: 'nope' }] })).rejects.toThrow('INVALID_ROUTES')
    await expect(c.update('claude', { routes: [{}] })).rejects.toThrow('INVALID_ROUTES')
    await expect(c.add({ templateId: 'zhipu', currency: 'EUR' })).rejects.toThrow('INVALID_CURRENCY')
  })
})

describe('套餐清单（Astra 1-2、1-8、1-10）', () => {
  const memoryStore = () => {
    const data = new Map()
    return { get: (k) => structuredClone(data.get(k)), set: async (k, v) => data.set(k, structuredClone(v)) }
  }
  it('移走再从同一模板加回：接回原 id、名字、币种和渠道', async () => {
    let n = 0
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => `p-arch000${++n}` })
    await c.add({ templateId: 'google' })
    await c.update('p-arch0001', { name: '我的 Google', currency: 'CNY', routes: [{ source: 'agy' }, { source: 'claude', provider: 'google' }] })
    await c.remove('p-arch0001')
    const back = (await c.add({ templateId: 'google' })).plans.at(-1)
    expect(back).toMatchObject({ id: 'p-arch0001', name: '我的 Google', currency: 'CNY' })
    expect(back.routes).toHaveLength(2)
    // 再加一张同模板的是新卡
    expect((await c.add({ templateId: 'google' })).plans.at(-1).id).toBe('p-arch0002')
  })
  it('手动归属：同一渠道只指定给一张卡', async () => {
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => 'p-codex0002' })
    await c.add({ templateId: 'custom' })
    await c.assign('codex', { source: 'agy', provider: 'google' })
    await c.assign('p-codex0002', { source: 'agy', provider: 'google' })
    const list = c.list().plans
    expect(list.find((p) => p.id === 'codex').routes.some((r) => r.pinned)).toBe(false)
    expect(list.find((p) => p.id === 'p-codex0002').routes).toEqual([{ pinned: true, source: 'agy', provider: 'google' }])
  })
  it('已经填过订阅费的套餐不许改币种', async () => {
    const c = createPlanCatalogService({ store: memoryStore(), hasCyclesFn: (id) => id === 'claude' })
    await expect(c.update('claude', { currency: 'CNY' })).rejects.toThrow('CURRENCY_LOCKED')
    await c.update('claude', { currency: 'USD', name: 'Claude' })
    expect((await c.update('codex', { currency: 'CNY' })).plans[1].currency).toBe('CNY')
  })
})

describe('按渠道归套餐的周期查询', () => {
  const plans = [plan('claude', 'claude'), plan('codex', 'codex'), plan('p-zhipu0001', 'zhipu')]
  const catalog = { list: () => ({ schemaVersion: 1, plans: structuredClone(plans) }) }
  const range = (over = {}) => ({ records: [rec('claude', 'claude-opus-5-5'), rec('claude', 'glm-5.3'), rec('zcode', 'glm-5.3', { provider: 'zhipu' }), rec('codepal', 'glm-5.3')], pending: false, failedSources: [], legacyDays: [], presentSources: ['claude', 'zcode', 'codepal'], cutoff: '2026-12-19T00:00:00.000Z', revision: 3, ...over })
  it('智谱套餐拿到 Claude Code 和 ZCode 里的 GLM，不拿 CodePal 后台的', async () => {
    const statistics = { getRangeRecords: vi.fn(async () => range()) }
    const daily = createPlanDailySummaryService({ statistics, catalog })
    const out = await daily.query('p-zhipu0001', { start: '2026-12-01', end: '2027-01-01' })
    expect(out.routed).toBe(true)
    expect(out.records.map((r) => r.source)).toEqual(['claude', 'zcode'])
    expect((await daily.query('claude', { start: '2026-12-01', end: '2027-01-01' })).records).toHaveLength(1)
  })
  it('套餐用到的来源失败才报失败；只有旧总数的日子只挡用到旧三家的套餐', async () => {
    const statistics = { getRangeRecords: vi.fn(async () => range({ failedSources: ['codex'], legacyDays: ['2026-12-02'] })) }
    const daily = createPlanDailySummaryService({ statistics, catalog })
    await expect(daily.query('codex', { start: '2026-12-01', end: '2027-01-01' })).rejects.toThrow('SOURCE_FAILED')
    await expect(daily.query('claude', { start: '2026-12-01', end: '2027-01-01' })).rejects.toThrow('SOURCE_UNVERIFIABLE')
    const agyOnly = { list: () => ({ schemaVersion: 1, plans: [plan('p-google001', 'google')] }) }
    const fine = createPlanDailySummaryService({ statistics, catalog: agyOnly })
    expect((await fine.query('p-google001', { start: '2026-12-01', end: '2027-01-01' })).records).toEqual([])
  })
  it('已归好的记录算费用时不再按厂商筛掉', async () => {
    const pricing = { models: { 'glm-5-3': { input: 1, output: 4, cacheRead: 0.3, cacheWrite: 1 } }, aliases: {} }
    const costs = await aggregatePlanCosts('p-zhipu0001', [rec('claude', 'glm-5.3')], pricing, { routed: true })
    expect(costs.total).toBeCloseTo((1000 * 1 + 100 * 4) / 1e6)
    expect(costs.excludedModels).toEqual([])
  })
  it('未归套餐和待确认按渠道列出', async () => {
    const statistics = { getRangeRecords: vi.fn(async () => range({ records: [rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }), rec('codepal', 'glm-5.3')] })) }
    const pricing = { exchangeRate: 7, models: {}, aliases: {} }
    const out = await createUnassignedQuery({ statistics, catalog, pricingFn: () => pricing })({ start: '2026-12-01', end: '2027-01-01' })
    expect(out.unassigned.map((r) => r.channel)).toEqual(['dsh:deepseek-official'])
    expect(out.ambiguous.map((r) => r.channel)).toEqual(['codepal:zhipu'])
    expect(out.unassigned[0].tokens).toBe(1100)
    expect(out.exchangeRate).toBe(7)
  })
})

describe('新套餐的最早用量日（Astra 1-3）', () => {
  const { createPlanEarliest } = require('../../electron/services/plan/planDailySummaryService')
  it('按渠道规则找这张卡最早能归到的那天；claude / codex 照旧按来源探测', async () => {
    const plans = [plan('claude', 'claude'), plan('p-google001', 'google')]
    const statistics = {
      getEarliestDate: vi.fn(async () => '2026-10-01'),
      getSourceEarliestDate: vi.fn(async () => '2026-08-06'),
      getRangeRecords: vi.fn(async () => ({ records: [rec('agy', 'gemini-helium', { timestamp: '2026-11-05T17:00:00.000Z', provider: 'google' }), rec('agy', 'gemini-helium', { timestamp: '2026-10-10T01:00:00.000Z', provider: 'google' }), rec('claude', 'claude-opus-5-5', { timestamp: '2026-10-01T01:00:00.000Z' })] })),
    }
    const earliest = createPlanEarliest({ statistics, catalog: { list: () => ({ plans }) }, nowFn: () => new Date('2026-12-19T04:00:00Z') })
    expect(await earliest('p-google001')).toBe('2026-10-10')
    expect(statistics.getRangeRecords).toHaveBeenCalledWith('2026-10-01', '2026-12-20', { wait: false })
    expect(await earliest('claude')).toBe('2026-08-06')
    expect(await earliest('p-missing01')).toBeNull()
  })
  it('历史还没算完：回「还不知道」，不拿算了一半的当最早日', async () => {
    const plans = [plan('p-google001', 'google')]
    const statistics = {
      getEarliestDate: async () => '2026-10-01',
      getRangeRecords: async () => ({ pending: true, records: [rec('agy', 'gemini-helium', { timestamp: '2026-12-10T01:00:00.000Z', provider: 'google' })] }),
    }
    const earliest = createPlanEarliest({ statistics, catalog: { list: () => ({ plans }) }, nowFn: () => new Date('2026-12-19T04:00:00Z') })
    expect(await earliest('p-google001')).toBeUndefined()
  })
})

describe('Astra 第 2 轮', () => {
  const memoryStore = () => {
    const data = new Map()
    return { get: (k) => structuredClone(data.get(k)), set: async (k, v) => data.set(k, structuredClone(v)) }
  }
  it('1-2 有周期的卡移走后再移走一大堆别的卡，加回来仍接回原 id', async () => {
    let n = 0
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => `p-many${String(++n).padStart(4, '0')}`, hasCyclesFn: (id) => id === 'p-many0001' })
    await c.add({ templateId: 'google' })
    await c.remove('p-many0001')
    for (let i = 0; i < 22; i++) await c.add({ templateId: 'custom', name: `自定义 ${i}` })
    for (const p of c.list().plans) await c.remove(p.id)
    expect((await c.add({ templateId: 'google' })).plans.at(-1).id).toBe('p-many0001')
  })
  it('1-8 手动指定只认那一条渠道：官方渠道指给 A、旧的无标识记录指给 B，各归各的', () => {
    const plans = [
      { id: 'p-aaaa00001', routes: [{ pinned: true, source: 'dsh', provider: 'deepseek-official' }] },
      { id: 'p-bbbb00001', routes: [{ pinned: true, source: 'dsh', provider: 'deepseek' }] },
    ]
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro', { provider: 'deepseek-official' }), plans).planId).toBe('p-aaaa00001')
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro'), plans).planId).toBe('p-bbbb00001')
  })
})

describe('没算进订阅的原因（接口 D）', () => {
  const reasonPlans = () => [
    plan('claude', 'claude'),
    plan('codex', 'codex'),
    plan('p-zhipu0001', 'zhipu'),
    plan('p-zhipu0002', 'zhipu'),
  ]
  it('P-08 五种原因都能出现：no-plan / explicit-only / needs-provider / tie / payg；命中套餐没有 reason', () => {
    const plans = reasonPlans()
    expect(routeRecord(rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }), plans)).toMatchObject({
      status: 'unassigned',
      reason: 'no-plan',
    })
    expect(routeRecord(rec('codepal', 'glm-5.3'), plans)).toMatchObject({ status: 'ambiguous', reason: 'explicit-only' })
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro'), plans)).toMatchObject({ status: 'ambiguous', reason: 'needs-provider' })
    expect(routeRecord(rec('claude', 'glm-5.3'), plans)).toMatchObject({ status: 'ambiguous', reason: 'tie' })
    expect(routeRecord(rec('codex', 'gpt-6-astra', { provider: 'openai' }), plans, [{ source: 'codex', provider: 'openai' }])).toMatchObject({
      planId: null,
      status: 'payg',
      reason: 'payg',
    })
    expect(routeRecord(rec('claude', 'claude-opus-5-5'), plans).reason).toBeUndefined()
  })

  it('P-08 routeRecords 给分不清/未归的记录带 reason；按量付费进 unassigned', () => {
    const plans = reasonPlans()
    const out = routeRecords(
      [
        rec('claude', 'claude-opus-5-5'),
        rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }),
        rec('codex', 'gpt-6-astra', { provider: 'openai' }),
        rec('codepal', 'glm-5.3'),
        rec('dsh', 'deepseek-v4-pro'),
        rec('claude', 'glm-5.3'),
      ],
      plans,
      [{ source: 'codex', provider: 'openai' }],
    )
    expect(out.byPlan.get('claude')).toHaveLength(1)
    expect(out.byPlan.get('claude')[0].reason).toBeUndefined()
    expect(out.unassigned.map((r) => [r.channel, r.reason])).toEqual([
      ['dsh:deepseek-official', 'no-plan'],
      ['codex:openai', 'payg'],
    ])
    expect(out.ambiguous.map((r) => [r.channel, r.reason])).toEqual([
      ['codepal:zhipu', 'explicit-only'],
      ['dsh:deepseek', 'needs-provider'],
      ['claude:zhipu', 'tie'],
    ])
  })

  it('P-08 按量付费匹配同 pinned：有原始供应商比原始，没有比家族', () => {
    const plans = [plan('p-zhipu0001', 'zhipu'), plan('codex', 'codex')]
    const raw = rec('zcode', 'glm-5.3', { provider: 'zhipu-api' })
    expect(routeRecord(raw, plans).planId).toBe('p-zhipu0001')
    expect(routeRecord(raw, plans, [{ source: 'zcode', provider: 'zhipu-api' }])).toMatchObject({ status: 'payg', reason: 'payg' })
    expect(routeRecord(raw, plans, [{ source: 'zcode', provider: 'zhipu' }]).planId).toBe('p-zhipu0001')
    const old = rec('dsh', 'deepseek-v4-pro')
    expect(routeRecord(old, plans, [{ source: 'dsh', provider: 'deepseek' }])).toMatchObject({ status: 'payg', reason: 'payg' })
    expect(routeRecord(old, plans, [{ source: 'dsh', provider: 'deepseek-official' }]).status).not.toBe('payg')
  })

  it('P-08 未归套餐和待确认每行带 reason，payg 行进 unassigned；同一渠道不同原因分两行', async () => {
    const plans = reasonPlans()
    const catalog = {
      list: () => ({ schemaVersion: 1, plans, payg: [{ source: 'codex', provider: 'openai' }] }),
    }
    const records = [
      rec('claude', 'claude-opus-5-5'),
      rec('dsh', 'deepseek-flash', { provider: 'deepseek-official' }),
      rec('codex', 'gpt-6-astra', { provider: 'openai' }),
      rec('dsh', 'deepseek-v4-pro'),
      rec('codepal', 'glm-5.3'),
      rec('claude', 'glm-5.3'),
    ]
    const statistics = { getRangeRecords: vi.fn(async () => ({ records, pending: false, failedSources: [], legacyDays: [], presentSources: [], cutoff: '2026-12-19T00:00:00.000Z', revision: 1 })) }
    const pricing = { exchangeRate: 7, models: {}, aliases: {} }
    const out = await createUnassignedQuery({ statistics, catalog, pricingFn: () => pricing })({ start: '2026-12-01', end: '2026-12-20' })
    expect(out.unassigned.map((r) => [r.channel, r.reason]).sort()).toEqual([
      ['codex:openai', 'payg'],
      ['dsh:deepseek-official', 'no-plan'],
    ])
    expect(out.ambiguous.map((r) => [r.channel, r.reason]).sort()).toEqual([
      ['claude:zhipu', 'tie'],
      ['codepal:zhipu', 'explicit-only'],
      ['dsh:deepseek', 'needs-provider'],
    ])
    expect([...out.unassigned, ...out.ambiguous].every((r) => typeof r.reason === 'string')).toBe(true)

    const tiePlans = [
      { id: 'p-tie000001', routes: [{ source: 'codepal', provider: 'zhipu', modelPrefix: 'glm-5' }] },
      { id: 'p-tie000002', routes: [{ source: 'codepal', provider: 'zhipu', modelPrefix: 'glm-5' }] },
    ]
    const tieStats = {
      getRangeRecords: vi.fn(async () => ({
        records: [
          rec('codepal', 'glm-5.3', { provider: 'zhipu' }),
          rec('codepal', 'glm-4', { provider: 'zhipu' }),
        ],
        pending: false,
        failedSources: [],
        legacyDays: [],
        presentSources: [],
        cutoff: '2026-12-19T00:00:00.000Z',
        revision: 1,
      })),
    }
    const split = await createUnassignedQuery({
      statistics: tieStats,
      catalog: { list: () => ({ schemaVersion: 1, plans: tiePlans }) },
      pricingFn: () => pricing,
    })({ start: '2026-12-01', end: '2026-12-20' })
    expect(split.ambiguous.map((r) => [r.channel, r.reason]).sort()).toEqual([
      ['codepal:zhipu', 'explicit-only'],
      ['codepal:zhipu', 'tie'],
    ])
  })

  it('P-08 设了按量付费的来源不进套餐查询', async () => {
    const plans = [plan('codex', 'codex')]
    const catalog = { list: () => ({ schemaVersion: 1, plans, payg: [{ source: 'codex', provider: 'openai' }] }) }
    const statistics = {
      getRangeRecords: vi.fn(async () => ({
        records: [rec('codex', 'gpt-6-astra', { provider: 'openai' })],
        pending: false,
        failedSources: [],
        legacyDays: [],
        presentSources: ['codex'],
        cutoff: '2026-12-19T00:00:00.000Z',
        revision: 1,
      })),
    }
    const daily = createPlanDailySummaryService({ statistics, catalog })
    expect((await daily.query('codex', { start: '2026-12-01', end: '2027-01-01' })).records).toEqual([])
  })
})

describe('按量付费存储（接口 E）', () => {
  const memoryStore = (initial) => {
    const data = new Map(initial ? [['planCatalogV1', structuredClone(initial)]] : [])
    return { get: (k) => structuredClone(data.get(k)), set: async (k, v) => data.set(k, structuredClone(v)) }
  }
  it('P-08 设按量付费：加入并去重，去掉所有卡同一来源的手动指定；取消移除', async () => {
    let n = 0
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => `p-payg000${++n}` })
    await c.add({ templateId: 'google' })
    await c.assign('codex', { source: 'dsh', provider: 'deepseek' })
    await c.assign('p-payg0001', { source: 'dsh', provider: 'deepseek-official' })
    const out = await c.setPayg('dsh', 'deepseek-official', true)
    expect(out.payg).toEqual([{ source: 'dsh', provider: 'deepseek-official' }])
    for (const p of out.plans) expect(p.routes.some((r) => r.pinned && r.source === 'dsh')).toBe(false)
    await c.setPayg('dsh', 'deepseek-official', true)
    expect(c.list().payg).toEqual([{ source: 'dsh', provider: 'deepseek-official' }])
    await c.setPayg('dsh', 'deepseek-official', false)
    expect(c.list().payg).toEqual([])
  })
  it('P-08 归到某订阅时自动从按量付费里去掉同一来源', async () => {
    const c = createPlanCatalogService({ store: memoryStore() })
    await c.setPayg('dsh', 'deepseek-official', true)
    await c.setPayg('codex', 'openai', true)
    await c.assign('codex', { source: 'dsh', provider: 'deepseek' })
    expect(c.list().payg).toEqual([{ source: 'codex', provider: 'openai' }])
    expect(c.list().plans.find((p) => p.id === 'codex').routes.some((r) => r.pinned && r.source === 'dsh')).toBe(true)
  })
  it('P-08 旧清单没有 payg 字段照常读；坏 payg 拒绝', async () => {
    const old = {
      schemaVersion: 1,
      plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] }],
    }
    const c = createPlanCatalogService({ store: memoryStore(old) })
    expect(c.list().payg).toBeUndefined()
    expect(() => createPlanCatalogService({ store: memoryStore({ ...old, payg: [{ source: 'nope' }] }) }).list()).toThrow('INVALID_CATALOG')
    expect(() => createPlanCatalogService({ store: memoryStore({ ...old, payg: [{ source: 'dsh', provider: 'bad provider!' }] }) }).list()).toThrow('INVALID_CATALOG')
    await expect(createPlanCatalogService({ store: memoryStore() }).setPayg('nope', undefined, true)).rejects.toThrow('INVALID_ROUTES')
  })
})


describe('第 1 轮后端审核修复（1-5 / 1-6 / 1-7）', () => {
  const memoryStore = () => {
    const data = new Map()
    return { get: (k) => structuredClone(data.get(k)), set: async (k, v) => data.set(k, structuredClone(v)) }
  }
  it('1-5 切换归属时同步清理归档卡的手动指定：移走 Codex→归 Claude→加回 Codex 不再 tie，payg 也清理归档', async () => {
    let n = 0
    const c = createPlanCatalogService({ store: memoryStore(), idFn: () => `p-new00000${++n}` })
    await c.assign('codex', { source: 'dsh', provider: 'deepseek-official' })
    await c.remove('codex')
    await c.assign('claude', { source: 'dsh', provider: 'deepseek-official' })
    const restored = await c.add({ templateId: 'codex' })
    const codex = restored.plans.find((p) => p.templateId === 'codex')
    expect(codex.routes.some((r) => r.pinned && r.source === 'dsh')).toBe(false)
    expect(codex.routes).toEqual([{ source: 'codex', provider: 'openai' }])
    expect(routeRecord(rec('dsh', 'deepseek-v4-pro', { provider: 'deepseek-official' }), restored.plans)).toMatchObject({
      planId: 'claude',
      status: 'plan',
    })

    const c2 = createPlanCatalogService({ store: memoryStore() })
    await c2.assign('codex', { source: 'dsh', provider: 'deepseek-official' })
    await c2.assign('codex', { source: 'agy', provider: 'google' })
    await c2.remove('codex')
    await c2.setPayg('dsh', 'deepseek-official', true)
    const archivedCodex = c2.list().archived.find((p) => p.templateId === 'codex')
    expect(archivedCodex.routes).toEqual([
      { source: 'codex', provider: 'openai' },
      { pinned: true, source: 'agy', provider: 'google' },
    ])
  })

  it('1-6 渠道标识先去首尾空白再按完整长度和字符集校验；不合法整次拒绝不截断；payg=false 不删原有合法条目', async () => {
    const long64 = 'a'.repeat(64)
    const tooLong = long64 + '!'
    // payg=true 超长：不写入截断后的渠道，也不清掉原来的手动归属
    const c = createPlanCatalogService({ store: memoryStore() })
    await c.assign('codex', { source: 'dsh', provider: 'deepseek' })
    await expect(c.setPayg('dsh', tooLong, true)).rejects.toThrow('INVALID_ROUTES')
    expect(c.list().payg).toBeUndefined()
    expect(c.list().plans.find((p) => p.id === 'codex').routes).toContainEqual({ pinned: true, source: 'dsh', provider: 'deepseek' })

    // payg=false 超长：不截断匹配，原有合法 64 字符条目还在
    const c2 = createPlanCatalogService({ store: memoryStore() })
    await c2.setPayg('dsh', long64, true)
    await expect(c2.setPayg('dsh', tooLong, false)).rejects.toThrow('INVALID_ROUTES')
    expect(c2.list().payg).toEqual([{ source: 'dsh', provider: long64 }])
    await expect(c2.setPayg('dsh', tooLong, true)).rejects.toThrow('INVALID_ROUTES')
    expect(c2.list().payg).toEqual([{ source: 'dsh', provider: long64 }])

    // 首尾空白去掉后合法；assign 的 provider 同样处理
    await c.setPayg('codex', '  OpenAI  ', true)
    expect(c.list().payg).toContainEqual({ source: 'codex', provider: 'openai' })
    await c.assign('claude', { source: 'dsh', provider: '  DeepSeek-Official  ' })
    expect(c.list().plans.find((p) => p.id === 'claude').routes).toContainEqual({
      pinned: true,
      source: 'dsh',
      provider: 'deepseek-official',
    })
    const before = c.list()
    await expect(c.assign('claude', { source: 'dsh', provider: tooLong })).rejects.toThrow('INVALID_ROUTES')
    await expect(c.assign('claude', { source: 'dsh', provider: 'bad provider!' })).rejects.toThrow('INVALID_ROUTES')
    expect(c.list()).toEqual(before)
  })

  it('1-7 codepal 的 Claude 默认也进待确认 explicit-only，不进按量合计；点名规则/payg/tie 优先级不变', async () => {
    const plans = [plan('claude', 'claude'), plan('codex', 'codex'), plan('p-zhipu0001', 'zhipu')]
    const cRecord = rec('codepal', 'Claude Opus 5.5')
    expect(routeRecord(cRecord, plans)).toMatchObject({ planId: null, status: 'ambiguous', reason: 'explicit-only' })
    const named = [...plans, { id: 'p-codepal001', templateId: 'custom', name: '自定义', currency: 'USD', routes: [{ source: 'codepal', provider: 'anthropic' }] }]
    expect(routeRecord(cRecord, named).planId).toBe('p-codepal001')
    expect(routeRecord(cRecord, plans, [{ source: 'codepal', provider: 'anthropic' }])).toMatchObject({ status: 'payg', reason: 'payg' })
    const tiePlans = [
      { id: 'p-tie000001', routes: [{ source: 'codepal', provider: 'anthropic' }] },
      { id: 'p-tie000002', routes: [{ source: 'codepal', provider: 'anthropic' }] },
    ]
    expect(routeRecord(cRecord, tiePlans)).toMatchObject({ status: 'ambiguous', reason: 'tie' })

    const statistics = {
      getRangeRecords: vi.fn(async () => ({
        records: [{ ...rec('codepal', 'Claude Opus 5.5', { provider: 'anthropic' }), input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }],
        pending: false,
        failedSources: [],
        failedReasons: {},
        legacyDays: [],
        presentSources: ['codepal'],
        cutoff: '2026-12-19T00:00:00.000Z',
        revision: 1,
      })),
    }
    const pricing = {
      exchangeRate: 7,
      aliases: {},
      models: { 'claude-opus-5-5': { displayName: 'Claude Opus 5.5', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
    }
    const out = await createUnassignedQuery({
      statistics,
      catalog: { list: () => ({ schemaVersion: 1, plans }) },
      pricingFn: () => pricing,
    })({ start: '2026-12-01', end: '2026-12-20' })
    expect(out.unassigned).toEqual([])
    expect(out.ambiguous.map((r) => [r.channel, r.reason, r.total])).toEqual([['codepal:anthropic', 'explicit-only', 4]])
  })
})
