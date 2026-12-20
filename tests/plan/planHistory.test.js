/* @vitest-environment node */
/** D2 订阅往期：每期倍数、第几天回本、缺价 / 来源失败 / 旧账。 @module tests/plan/planHistory */
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createPlanHistory } = require('../../electron/services/plan/planHistoryService')
const { aggregatePlanCosts } = require('../../electron/services/plan/planUsageService')

const dayOf = (ts) => new Date(Date.parse(ts) + 8 * 3600000).toISOString().slice(0, 10)
const rec = (date, model, input, extra = {}) => ({
  source: 'claude',
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheCreate: 0,
  timestamp: `${date}T02:00:00.000Z`,
  ...extra,
})
const pricing = {
  exchangeRate: 6.73,
  aliases: {},
  models: {
    'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    'glm-5-3': { displayName: 'GLM 5.3', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    'gemini-helium': { displayName: 'Gemini Helium', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    'gpt-6-astra': { displayName: 'GPT-6.3 Astra', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
  },
}
const catalog = {
  list: () => ({
    schemaVersion: 1,
    plans: [
      { id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
      { id: 'codex', templateId: 'codex', name: 'Codex', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
      { id: 'p-cny00001', templateId: 'zhipu', name: '智谱', currency: 'CNY', routes: [{ provider: 'zhipu' }] },
      { id: 'p-google001', templateId: 'google', name: 'Google', currency: 'USD', routes: [{ source: 'agy' }] },
    ],
  }),
}
const planOf = (id, cycles) => {
  const base = catalog.list().plans.find((p) => p.id === id)
  return { ...base, cycles }
}
const makeLedger = (plan) => ({ readLedger: vi.fn(async () => ({ plan: structuredClone(plan), today: '2026-12-18' })) })
const makeStats = (records, overrides = {}) => ({
  getRangeRecords: vi.fn(async (start, end) => {
    const result = {
      records: records.filter((r) => {
        const day = dayOf(r.timestamp)
        return day >= start && day < end
      }),
      pending: false,
      failedSources: [],
      legacyDays: [],
      presentSources: [],
      cutoff: '2026-12-18T04:00:00.000Z',
      revision: 1,
    }
    const extra = typeof overrides === 'function' ? overrides(start, end) : overrides
    return { ...result, ...extra }
  }),
})
const nowFn = () => new Date('2026-12-18T04:00:00.000Z')

describe('订阅往期（接口 C）', () => {
  it('P-01/P-02 两期往期加本期：每期倍数、第几天回本、本期结束日截到明天', async () => {
    const cycles = [
      { id: 'c1', start: '2026-09-20', end: '2026-10-20', price: 20, estimated: true },
      { id: 'c2', start: '2026-10-20', end: '2026-11-20', price: 20 },
      { id: 'c3', start: '2026-11-20', end: '2026-12-20', price: 20 },
    ]
    const records = [
      rec('2026-09-25', 'claude-sonnet-5-5', 30_000_000),
      rec('2026-10-20', 'claude-sonnet-5-5', 20_000_000),
      rec('2026-11-20', 'claude-sonnet-5-5', 10_000_000),
      rec('2026-11-21', 'claude-sonnet-5-5', 5_000_000),
    ]
    const ledger = makeLedger(planOf('claude', cycles))
    const statistics = makeStats(records)
    const history = createPlanHistory({ ledger, catalog, statistics, pricingFn: () => pricing, nowFn })
    const data = await history('claude')
    expect(data.planId).toBe('claude')
    expect(data.cycles).toHaveLength(3)
    const [c1, c2, c3] = data.cycles
    expect(c1).toMatchObject({
      id: 'c1',
      start: '2026-09-20',
      end: '2026-10-20',
      price: 20,
      currency: 'USD',
      estimated: true,
      current: false,
      valueUSD: 30,
      breakevenDay: 6,
      missingModels: [],
      failedSources: [],
      exchangeRate: 6.73,
    })
    expect(c1.multiplier).toBeCloseTo(1.5)
    expect(c2).toMatchObject({ id: 'c2', estimated: false, current: false, valueUSD: 20, breakevenDay: 1 })
    expect(c2.multiplier).toBeCloseTo(1)
    // 本期：算到今天（2026-12-18，北京），结束日截到明天；还没回本
    expect(c3).toMatchObject({
      id: 'c3',
      start: '2026-11-20',
      end: '2026-12-20',
      current: true,
      valueUSD: 15,
      breakevenDay: null,
    })
    expect(c3.multiplier).toBeCloseTo(0.75)
    expect(statistics.getRangeRecords.mock.calls).toEqual([
      ['2026-09-20', '2026-10-20'],
      ['2026-10-20', '2026-11-20'],
      ['2026-11-20', '2026-12-19'],
    ])
  })

  it('P-01 人民币套餐按 exchangeRate 折美元后算倍数和回本天', async () => {
    const cycles = [{ id: 'z1', start: '2026-12-01', end: '2027-01-01', price: 67.3 }]
    const records = [rec('2026-12-02', 'glm-5.3', 15_000_000, { source: 'zcode', provider: 'zhipu' })]
    const ledger = makeLedger(planOf('p-cny00001', cycles))
    const history = createPlanHistory({ ledger, catalog, statistics: makeStats(records), pricingFn: () => pricing, nowFn })
    const [cycle] = (await history('p-cny00001')).cycles
    expect(cycle).toMatchObject({
      currency: 'CNY',
      price: 67.3,
      exchangeRate: 6.73,
      valueUSD: 15,
      breakevenDay: 2,
      missingModels: [],
    })
    expect(cycle.multiplier).toBeCloseTo(15 / (67.3 / 6.73), 4)
  })

  it('P-04 部分模型缺价：列出缺价模型、倍数按已知价算；全缺价：valueUSD 和 multiplier 为 null', async () => {
    const cycles = [
      { id: 'm1', start: '2026-11-01', end: '2026-11-10', price: 20 },
      { id: 'm2', start: '2026-11-10', end: '2026-11-20', price: 20 },
    ]
    const records = [
      rec('2026-11-02', 'claude-sonnet-5-5', 10_000_000),
      rec('2026-11-03', 'mystery-model', 1_000_000, { provider: 'anthropic' }),
      rec('2026-11-04', 'mystery-model', 2_000_000, { provider: 'anthropic' }),
      rec('2026-11-11', 'mystery-model', 5_000_000, { provider: 'anthropic' }),
    ]
    const ledger = makeLedger(planOf('claude', cycles))
    const history = createPlanHistory({ ledger, catalog, statistics: makeStats(records), pricingFn: () => pricing, nowFn })
    const [partial, allMissing] = (await history('claude')).cycles
    expect(partial).toMatchObject({
      valueUSD: 10,
      breakevenDay: null,
      missingModels: ['mystery-model'],
    })
    expect(partial.multiplier).toBeCloseTo(0.5)
    expect(allMissing).toMatchObject({
      valueUSD: null,
      multiplier: null,
      breakevenDay: null,
      missingModels: ['mystery-model'],
    })
  })

  it('P-05 来源读失败只报这张卡用到的来源，原因取 failedReasons；没有原因时 code 为 UNKNOWN', async () => {
    const cycles = [{ id: 'f1', start: '2026-11-01', end: '2026-11-10', price: 20 }]
    const records = [rec('2026-11-02', 'gpt-6-astra', 20_000_000, { source: 'codex', provider: 'openai' })]
    const ledger = makeLedger(planOf('codex', cycles))
    const withReason = createPlanHistory({
      ledger,
      catalog,
      statistics: makeStats(records, {
        failedSources: ['codex', 'claude'],
        failedReasons: { codex: { code: 'EACCES', path: '~/.codex/sessions' } },
      }),
      pricingFn: () => pricing,
      nowFn,
    })
    const [cycle] = (await withReason('codex')).cycles
    expect(cycle.failedSources).toEqual([{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }])
    // 有失败时倍数照算，前端显示「—」
    expect(cycle.valueUSD).toBe(20)
    expect(cycle.multiplier).toBeCloseTo(1)

    const noReason = createPlanHistory({
      ledger,
      catalog,
      statistics: makeStats(records, { failedSources: ['codex', 'claude'] }),
      pricingFn: () => pricing,
      nowFn,
    })
    expect((await noReason('codex')).cycles[0].failedSources).toEqual([{ id: 'codex', code: 'UNKNOWN', path: '' }])
  })

  it('P-04 旧总数日子分不出归属：用到旧三家（claude/codex/dsh）的卡算不出，只用新来源的照常', async () => {
    const cycles = [{ id: 'l1', start: '2026-11-01', end: '2026-11-10', price: 20 }]
    const claudeLedger = makeLedger(planOf('claude', cycles))
    const claudeHistory = createPlanHistory({
      ledger: claudeLedger,
      catalog,
      statistics: makeStats([rec('2026-11-02', 'claude-sonnet-5-5', 20_000_000)], { legacyDays: ['2026-11-05'] }),
      pricingFn: () => pricing,
      nowFn,
    })
    const [claudeCycle] = (await claudeHistory('claude')).cycles
    expect(claudeCycle).toMatchObject({ valueUSD: null, multiplier: null, breakevenDay: null, unverifiable: true })

    const googleLedger = makeLedger(planOf('p-google001', cycles))
    const googleHistory = createPlanHistory({
      ledger: googleLedger,
      catalog,
      statistics: makeStats(
        [rec('2026-11-02', 'gemini-helium', 20_000_000, { source: 'agy', provider: 'google' })],
        { legacyDays: ['2026-11-05'] },
      ),
      pricingFn: () => pricing,
      nowFn,
    })
    const [googleCycle] = (await googleHistory('p-google001')).cycles
    expect(googleCycle).toMatchObject({ valueUSD: 20, breakevenDay: 2 })
    expect(googleCycle.multiplier).toBeCloseTo(1)
    expect(googleCycle.unverifiable).toBeUndefined()
  })

  it('P-07 没设订阅（没有 cycles）返回空列表；清单里没有的套餐报 INVALID_PLAN', async () => {
    const ledger = makeLedger(planOf('claude', []))
    const statistics = makeStats([])
    const history = createPlanHistory({ ledger, catalog, statistics, pricingFn: () => pricing, nowFn })
    expect(await history('claude')).toEqual({ planId: 'claude', cycles: [] })
    expect(statistics.getRangeRecords).not.toHaveBeenCalled()
    await expect(history('p-missing01')).rejects.toThrow('INVALID_PLAN')
  })

  it('1-1 区间还没统计完（range.pending）时该期标 pending 且三个数值为 null，统计完成后照常算出', async () => {
    const cycles = [
      { id: 'p1', start: '2026-11-20', end: '2026-12-20', price: 8 },
      { id: 'p2', start: '2026-12-20', end: '2027-01-20', price: 8 },
    ]
    const pricing8 = {
      ...pricing,
      models: {
        ...pricing.models,
        'gpt-6-astra': { displayName: 'GPT-6.3 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
      },
    }
    const records = [
      rec('2026-12-19', 'gpt-6-astra', 2_000_000, { source: 'codex', provider: 'openai' }),
      rec('2026-12-20', 'gpt-6-astra', 1_000_000, { source: 'codex', provider: 'openai' }),
    ]
    const ledger = makeLedger(planOf('codex', cycles))
    const now = () => new Date('2026-12-19T16:02:00.000Z') // 北京 2026-12-20 00:02
    const pending = await createPlanHistory({
      ledger,
      catalog,
      statistics: makeStats(records, () => ({ pending: true })),
      pricingFn: () => pricing8,
      nowFn: now,
    })('codex')
    expect(pending.cycles).toHaveLength(2)
    for (const cycle of pending.cycles) {
      expect(cycle.pending).toBe(true)
      expect(cycle.valueUSD).toBeNull()
      expect(cycle.multiplier).toBeNull()
      expect(cycle.breakevenDay).toBeNull()
    }
    const done = await createPlanHistory({
      ledger,
      catalog,
      statistics: makeStats(records),
      pricingFn: () => pricing8,
      nowFn: now,
    })('codex')
    expect(done.cycles[0]).toMatchObject({ valueUSD: 16, multiplier: 2, breakevenDay: 30 })
    expect(done.cycles[0].pending).toBeUndefined()
    expect(done.cycles[1]).toMatchObject({ valueUSD: 8, multiplier: 1, breakevenDay: 1 })
    expect(done.cycles[1].pending).toBeUndefined()
  })


  it('1-8 失败原因里的异常文字不透传：不能匹配稳定错误码一律 UNKNOWN', async () => {
    const cycles = [{ id: 's1', start: '2026-11-01', end: '2026-11-10', price: 20 }]
    const records = [rec('2026-11-02', 'gpt-6-astra', 20_000_000, { source: 'codex', provider: 'openai' })]
    const ledger = makeLedger(planOf('codex', cycles))
    const badText = 'ENOENT: no such file /home/tester/.codex/sessions/secret.jsonl'
    const history = createPlanHistory({
      ledger,
      catalog,
      statistics: makeStats(records, {
        failedSources: [{ id: 'codex', code: badText }],
        failedReasons: { codex: { code: badText, path: '~/.codex/sessions' } },
      }),
      pricingFn: () => pricing,
      nowFn,
    })
    const [cycle] = (await history('codex')).cycles
    expect(cycle.failedSources).toEqual([{ id: 'codex', code: 'UNKNOWN', path: '~/.codex/sessions' }])
    expect(JSON.stringify(cycle.failedSources)).not.toContain('secret.jsonl')
  })


  it('本期返回账本真实结束日，内部取统计和逐日累加只截到明天（算到今天）', async () => {
    const cycles = [{ id: 'e1', start: '2026-12-05', end: '2027-01-05', price: 20 }]
    const records = [
      rec('2026-12-20', 'claude-sonnet-5-5', 10_000_000),
      rec('2026-12-25', 'claude-sonnet-5-5', 20_000_000),
    ]
    const ledger = makeLedger(planOf('claude', cycles))
    const statistics = makeStats(records)
    const history = createPlanHistory({
      ledger,
      catalog,
      statistics,
      pricingFn: () => pricing,
      nowFn: () => new Date('2026-12-20T04:00:00.000Z'),
    })
    const [cycle] = (await history('claude')).cycles
    expect(cycle.end).toBe('2027-01-05')
    expect(cycle.valueUSD).toBe(10)
    expect(statistics.getRangeRecords).toHaveBeenCalledWith('2026-12-05', '2026-12-21')
  })

})

describe('往期结果内存缓存（3.0.2 冷启动）', () => {
  const CYCLES = [
    { id: 'c1', start: '2026-11-01', end: '2026-11-04', price: 20 },
    { id: 'c2', start: '2026-11-04', end: '2026-11-07', price: 20 },
    { id: 'c3', start: '2026-11-07', end: '2026-11-12', price: 20 },
  ]
  const makeRecords = () => [
    rec('2026-11-02', 'gpt-6-astra', 10_000_000, { source: 'codex', provider: 'openai' }),
    rec('2026-11-03', 'gpt-6-astra', 5_000_000, { source: 'codex', provider: 'openai' }),
    rec('2026-11-05', 'gpt-6-astra', 20_000_000, { source: 'codex', provider: 'openai' }),
    rec('2026-11-08', 'gpt-6-astra', 10_000_000, { source: 'codex', provider: 'openai' }),
    rec('2026-11-09', 'gpt-6-astra', 10_000_000, { source: 'codex', provider: 'openai' }),
  ]
  function fixture({ cyclesByPlan = { codex: structuredClone(CYCLES) }, records = makeRecords() } = {}) {
    const state = {
      cyclesByPlan: structuredClone(cyclesByPlan),
      plans: structuredClone(catalog.list().plans),
      payg: [],
      records: structuredClone(records),
      pricing: { ...structuredClone(pricing), version: 'p-test-1' },
      dayVersions: new Map(),
      cutoff: '2026-12-18T04:00:00.000Z',
      revision: 1,
      ledgerReads: vi.fn(),
      aggregate: vi.fn((...args) => aggregatePlanCosts(...args)),
    }
    const mutableCatalog = {
      list: () => ({ plans: structuredClone(state.plans), payg: structuredClone(state.payg) }),
    }
    const ledger = {
      readLedger: vi.fn(async (planId) => {
        state.ledgerReads(planId)
        const plan = state.plans.find((item) => item.id === planId)
        return { plan: { ...structuredClone(plan || { id: planId }), cycles: structuredClone(state.cyclesByPlan[planId] || []) } }
      }),
    }
    const statistics = {
      getRangeRecords: vi.fn(async (start, end) => {
        const filtered = state.records.filter((record) => {
          const day = dayOf(record.timestamp)
          return day >= start && day < end
        })
        return {
          records: filtered,
          pending: false,
          failedSources: [],
          failedReasons: {},
          legacyDays: [],
          presentSources: [],
          cutoff: state.cutoff,
          revision: state.revision,
        }
      }),
      getPublishedRangeVersion: vi.fn(async (start, end) => {
        const parts = []
        for (let time = Date.parse(start + 'T00:00:00Z'); time < Date.parse(end + 'T00:00:00Z'); time += 86400000) {
          const day = new Date(time).toISOString().slice(0, 10)
          parts.push(`${day}:${state.dayVersions.get(day) || 'v1'}`)
        }
        return parts.join('|')
      }),
    }
    const history = createPlanHistory({
      ledger,
      catalog: mutableCatalog,
      statistics,
      pricingFn: () => state.pricing,
      nowFn,
      aggregateCostsFn: state.aggregate,
    })
    return { state, mutableCatalog, ledger, statistics, history }
  }
  const aggregateDays = (calls, from = 0) =>
    calls.slice(from).map((call) => dayOf(call[1][0].timestamp))

  it('同一卡连续两次：第二次已结束的往期不调用 aggregatePlanCosts，只重算本期', async () => {
    const f = fixture()
    const first = await f.history('codex')
    expect(first.cycles).toHaveLength(3)
    expect(f.state.aggregate).toHaveBeenCalledTimes(5)
    const rangeCallsFirst = f.statistics.getRangeRecords.mock.calls.length

    const second = await f.history('codex')
    expect(second).toEqual(first)
    expect(f.state.aggregate).toHaveBeenCalledTimes(7)
    expect(aggregateDays(f.state.aggregate.mock.calls, 5)).toEqual(['2026-11-08', '2026-11-09'])
    expect(f.statistics.getRangeRecords.mock.calls.slice(rangeCallsFirst).map(([start, end]) => [start, end]))
      .toEqual([['2026-11-07', '2026-11-12']])
  })

  it('改价格（价格表 version 或用户自填价）→ 对应往期重算', async () => {
    const f = fixture()
    await f.history('codex')
    expect(f.state.aggregate).toHaveBeenCalledTimes(5)

    // 只改用户自填价（version 不变，models 里 own 价变了）
    f.state.pricing = {
      ...f.state.pricing,
      models: {
        ...f.state.pricing.models,
        'gpt-6-astra': { ...f.state.pricing.models['gpt-6-astra'], input: 2, own: true },
      },
    }
    const changedOverride = await f.history('codex')
    expect(changedOverride.cycles[0].valueUSD).toBe(30)
    expect(f.state.aggregate.mock.calls.length).toBeGreaterThan(5)
    const afterOverride = f.state.aggregate.mock.calls.length

    // 再改价格表 version
    f.state.pricing = { ...f.state.pricing, version: 'p-test-2' }
    const changedVersion = await f.history('codex')
    expect(changedVersion.cycles[0].valueUSD).toBe(30)
    expect(f.state.aggregate.mock.calls.length).toBeGreaterThan(afterOverride)
    expect(aggregateDays(f.state.aggregate.mock.calls, afterOverride)).toContain('2026-11-02')
  })

  it('改路由清单（本卡 routes 或 payg）→ 对应往期重算', async () => {
    const f = fixture()
    await f.history('codex')
    const before = f.state.aggregate.mock.calls.length

    f.state.plans.find((plan) => plan.id === 'codex').routes.push({ source: 'codex', provider: 'openai' })
    await f.history('codex')
    const afterRoute = f.state.aggregate.mock.calls.length
    expect(afterRoute).toBeGreaterThan(before)
    expect(aggregateDays(f.state.aggregate.mock.calls, before)).toContain('2026-11-02')

    const beforePaygRanges = f.statistics.getRangeRecords.mock.calls.length
    f.state.payg.push({ source: 'codex', provider: 'openai' })
    const paygResult = await f.history('codex')
    expect(f.statistics.getRangeRecords.mock.calls.slice(beforePaygRanges).map(([start]) => start))
      .toContain('2026-11-01')
    expect(paygResult.cycles[0].valueUSD).toBe(0)
  })

  it('某个往期日子的已发布快照条目版本变了 → 只重算包含那天的期', async () => {
    const f = fixture()
    const first = await f.history('codex')
    expect(first.cycles[1].valueUSD).toBe(20)
    const aggregateBefore = f.state.aggregate.mock.calls.length
    const rangesBefore = f.statistics.getRangeRecords.mock.calls.length

    const nov5 = f.state.records.find((record) => dayOf(record.timestamp) === '2026-11-05')
    nov5.input = 30_000_000
    f.state.dayVersions.set('2026-11-05', 'v2')

    const second = await f.history('codex')
    expect(second.cycles[1].valueUSD).toBe(30)
    expect(second.cycles[0].valueUSD).toBe(first.cycles[0].valueUSD)
    expect(aggregateDays(f.state.aggregate.mock.calls, aggregateBefore)).toEqual(['2026-11-05', '2026-11-08', '2026-11-09'])
    expect(f.statistics.getRangeRecords.mock.calls.slice(rangesBefore).map(([start]) => start))
      .toEqual(['2026-11-04', '2026-11-07'])
  })

  it('同一 planId 并发多次请求共用一次计算，结果一致', async () => {
    const f = fixture()
    const results = await Promise.all([f.history('codex'), f.history('codex'), f.history('codex')])
    expect(f.state.ledgerReads).toHaveBeenCalledTimes(1)
    expect(f.statistics.getRangeRecords).toHaveBeenCalledTimes(3)
    expect(f.state.aggregate).toHaveBeenCalledTimes(5)
    expect(results[0]).toEqual(results[1])
    expect(results[1]).toEqual(results[2])
  })

  it('删卡时清掉该卡缓存：重新加回同卡同周期会重新算，不拿旧结果', async () => {
    const cyclesByPlan = {
      claude: [{ id: 'k1', start: '2026-11-01', end: '2026-11-04', price: 20 }],
      codex: structuredClone(CYCLES),
    }
    const f = fixture({ cyclesByPlan })
    const claudeRecords = [rec('2026-11-02', 'claude-sonnet-5-5', 10_000_000, { source: 'claude', provider: 'anthropic' })]
    f.state.records.push(...claudeRecords)
    const claudeHistory = createPlanHistory({
      ledger: f.ledger,
      catalog: f.mutableCatalog,
      statistics: f.statistics,
      pricingFn: () => f.state.pricing,
      nowFn,
      aggregateCostsFn: f.state.aggregate,
    })
    await claudeHistory('claude')
    const before = f.state.aggregate.mock.calls.length

    const claudePlan = f.state.plans.find((plan) => plan.id === 'claude')
    f.state.plans = f.state.plans.filter((plan) => plan.id !== 'claude')
    await f.history('codex')
    f.state.plans.push(claudePlan)
    await claudeHistory('claude')
    expect(f.state.aggregate.mock.calls.length).toBeGreaterThan(before)
    expect(aggregateDays(f.state.aggregate.mock.calls, before)).toContain('2026-11-02')
  })
})
