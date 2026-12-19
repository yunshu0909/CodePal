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
  it('供应商标识归到家族', () => {
    expect(providerFamily('deepseek-official')).toBe('deepseek')
    expect(providerFamily('baiduqianfan')).toBe('baiduqianfan')
    expect(providerFamily('zhipu-coding-plan')).toBe('zhipu')
    expect(providerFamily('ZAI')).toBe('zhipu')
    expect(providerFamily('dashscope')).toBe('bailian')
    expect(providerFamily('openrouter')).toBe('openrouter')
  })
  it('没带供应商时按模型名推断；Claude 显示名、带前缀的模型名都认得', () => {
    expect(channelOf(rec('claude', 'Claude Sonnet 5.5'))).toEqual({ source: 'claude', provider: 'anthropic' })
    expect(channelOf(rec('claude', 'glm-5.3'))).toEqual({ source: 'claude', provider: 'zhipu' })
    expect(channelOf(rec('dsh', 'baiduqianfan/deepseek-v4.1-flash-1214'))).toEqual({ source: 'dsh', provider: 'baiduqianfan' })
    expect(channelOf(rec('codex', 'gpt-6-astra'))).toEqual({ source: 'codex', provider: 'openai' })
    expect(channelOf(rec('agy', 'claude-opus-5-5', { provider: 'google' }))).toEqual({ source: 'agy', provider: 'google' })
    expect(channelOf(rec('kimi', 'kimi-for-coding'))).toEqual({ source: 'kimi', provider: 'moonshot' })
    expect(channelOf(rec('zcode', 'deepseek-v4-pro', { provider: 'baiduqianfan' }))).toEqual({ source: 'zcode', provider: 'baiduqianfan' })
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
  it('CodePal 后台调用分不清按量和套餐：有套餐按供应商想要它 → 待确认；规则点名 codepal 才归', () => {
    expect(routeRecord(rec('codepal', 'glm-5.3'), plans).status).toBe('ambiguous')
    expect(routeRecord(rec('codepal', 'MiniMax-M3'), plans).status).toBe('unassigned')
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
  it('routeRecords 分三堆并标上渠道', () => {
    const out = routeRecords([rec('claude', 'claude-opus-5-5'), rec('dsh', 'deepseek-flash'), rec('codepal', 'glm-5.3')], plans)
    expect(out.byPlan.get('claude')).toHaveLength(1)
    expect(out.byPlan.get('claude')[0].channel).toBe('claude:anthropic')
    expect(out.unassigned.map((r) => r.channel)).toEqual(['dsh:deepseek'])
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
    expect(out.unassigned.map((r) => r.channel)).toEqual(['dsh:deepseek'])
    expect(out.ambiguous.map((r) => r.channel)).toEqual(['codepal:zhipu'])
    expect(out.unassigned[0].tokens).toBe(1100)
    expect(out.exchangeRate).toBe(7)
  })
})
