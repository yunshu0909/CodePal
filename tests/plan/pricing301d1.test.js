/* @vitest-environment node */
/** D1 U-04 / P-04：价格表补三个 OpenAI 官方价；自填价只在价格表缺有效价时生效。 @module tests/plan/pricing301d1 */
import { it, expect } from 'vitest'
import { createRequire } from 'node:module'
import pricing from '../../src/config/pricing.json'
import { normalizeModelKey } from '../../electron/services/modelAlias.mjs'
import { calculateCosts, setPricingOverride } from '../../src/store/costCalculator.js'

const require = createRequire(import.meta.url)
const { HARDCODED_PRICING_FALLBACK: fallback, validatePricing } = require('../../electron/services/registries/pricingRegistry')
const { getEffectivePricing, aggregatePlanCosts } = require('../../electron/services/plan/planUsageService')
const { createPlanPriceOverrideService } = require('../../electron/services/plan/planPriceOverrideService')

const NEW_MODELS = {
  'gpt-6-3-astra': { displayName: 'GPT-6.3 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  'gpt-6-2-sol': { displayName: 'GPT-6.2 Sol', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6-2-astra': { displayName: 'GPT-6.2 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
}

const base = (models, extra = {}) => ({ version: '2026-12-20', exchangeRate: 7, models, aliases: {}, ...extra })
const price = (input, extra = {}) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, ...extra })
const rec = (timestamp, model, input = 1e6) => ({
  timestamp,
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheCreate: 0,
  source: 'codex',
})

it('U-04 价格表与兜底表按同一顺序补上三个 OpenAI 官方价，带点模型名能归一命中', async () => {
  for (const [key, entry] of Object.entries(NEW_MODELS)) {
    expect(pricing.models[key], key).toEqual(entry)
    expect(fallback.models[key], key).toEqual(entry)
  }
  expect(validatePricing(pricing).valid).toBe(true)
  // 两处顺序一致：三个新键在各自文件里按同一相对顺序出现
  const newOrder = ['gpt-6-3-astra', 'gpt-6-2-sol', 'gpt-6-2-astra']
  const relativeOrder = (keys) => keys.filter((key) => newOrder.includes(key))
  expect(relativeOrder(Object.keys(pricing.models))).toEqual(newOrder)
  expect(relativeOrder(Object.keys(fallback.models))).toEqual(newOrder)

  expect(normalizeModelKey('gpt-6.3-astra')).toBe('gpt-6-3-astra')
  expect(normalizeModelKey('gpt-6.2-sol')).toBe('gpt-6-2-sol')
  expect(normalizeModelKey('gpt-6.2-astra')).toBe('gpt-6-2-astra')

  const dotted = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra']
  const expectedCost = { 'gpt-6.3-astra': 58.4, 'gpt-6.2-sol': 14.6, 'gpt-6.2-astra': 58.4 }
  for (const name of dotted) {
    const result = calculateCosts([{ name, input: 1e6, output: 1e6, cacheRead: 1e6, cacheCreate: 1e6 }])
    expect(result.modelCosts.get(name), name).toBeCloseTo(expectedCost[name], 6)
    // 主进程订阅费用同样按归一后的模型名命中
    const aggregated = await aggregatePlanCosts('codex', [rec('2026-12-20T04:00:00Z', name, 1e6)], pricing)
    const row = aggregated.models.find((m) => m.key === normalizeModelKey(name))
    expect(row, name).toBeTruthy()
    expect(row.cost, name).toBeCloseTo(NEW_MODELS[normalizeModelKey(name)].input, 6)
  }
  // 兜底表单独也能算
  const fromFallback = await aggregatePlanCosts('codex', [rec('2026-12-20T04:00:00Z', 'gpt-6.3-astra', 1e6)], fallback)
  expect(fromFallback.total).toBeCloseTo(8, 6)
})

it('P-04 自填价只在价格表没有该模型的有效价时生效，自填记录仍在', async () => {
  const packaged = base({ 'gpt-5-5': price(1, { output: 1, cacheRead: 1, cacheWrite: 1 }) })
  const remote = base({
    'gpt-5-5': price(2, { output: 2, cacheRead: 2, cacheWrite: 2 }),
    'gpt-6-3-astra': price(8, { output: 40, cacheRead: 0.4, cacheWrite: 10 }),
  })
  const data = {}
  const store = { get: (k) => structuredClone(data[k]), set: (k, v) => { data[k] = structuredClone(v) } }
  const overrides = createPlanPriceOverrideService({ store })
  overrides.set('gpt-5.5', price(3, { output: 3, cacheRead: 3, cacheWrite: 3 }))
  overrides.set('gpt-6.3-astra', price(99, { output: 99, cacheRead: 99, cacheWrite: 99 }))
  overrides.set('gpt-7', price(4, { output: 4, cacheRead: 4, cacheWrite: 4 }))

  const snapshot = getEffectivePricing(packaged, remote, overrides.list())
  // 官方价优先（远端合并价）；自填被忽略，但记录还在
  expect(snapshot.models['gpt-5-5']).toMatchObject({ input: 2, output: 2 })
  expect(snapshot.models['gpt-6-3-astra']).toMatchObject({ input: 8, output: 40 })
  expect(snapshot.models['gpt-5-5'].own).toBeUndefined()
  expect(snapshot.models['gpt-6-3-astra'].own).toBeUndefined()
  expect(overrides.list()['gpt-5-5'].input).toBe(3)
  expect(overrides.list()['gpt-6-3-astra'].input).toBe(99)
  // 价格表没有的模型：自填生效并标 own
  expect(snapshot.models['gpt-7']).toMatchObject({ input: 4, output: 4, own: true })

  const costs = await aggregatePlanCosts(
    'codex',
    [
      rec('2026-12-20T04:00:00Z', 'gpt-5.5', 1e6),
      rec('2026-12-20T04:00:00Z', 'gpt-6.3-astra', 1e6),
      rec('2026-12-20T04:00:00Z', 'gpt-7', 1e6),
    ],
    snapshot
  )
  expect(costs.models.find((m) => m.key === 'gpt-5-5')).toMatchObject({ cost: 2, own: false })
  expect(costs.models.find((m) => m.key === 'gpt-6-3-astra')).toMatchObject({ cost: 8, own: false })
  expect(costs.models.find((m) => m.key === 'gpt-7')).toMatchObject({ cost: 4, own: true })
})

it('P-04 价格表里有条目但价格不完整/无效时，自填价仍可补上', () => {
  const packaged = base({ 'gpt-bad': { displayName: 'GPT Bad', input: 1 } })
  const snapshot = getEffectivePricing(packaged, undefined, { 'gpt-bad': price(5) })
  expect(snapshot.models['gpt-bad']).toMatchObject({ displayName: 'GPT Bad', input: 5, output: 0, cacheRead: 0, cacheWrite: 0, own: true })
})

it('P-04 自填价匹配走与模型聚合相同的归一化 key', () => {
  const data = {}
  const store = { get: (k) => structuredClone(data[k]), set: (k, v) => { data[k] = structuredClone(v) } }
  const overrides = createPlanPriceOverrideService({ store })
  overrides.set('GPT-7.5 Nova', price(6))
  const snapshot = getEffectivePricing(base({}), undefined, overrides.list())
  expect(snapshot.models[normalizeModelKey('GPT-7.5 Nova')]).toMatchObject({ input: 6, own: true })
})

it('1-4 别名目标已有官方价时跳过自填价（存储不删）；用量页与订阅页同一笔 100 万输入算出同样的官方价', async () => {
  const official = price(0.148692, { output: 0.594769, cacheRead: 0.002974, cacheWrite: 0.148692 })
  const packaged = base({ 'deepseek-v4-1-flash': official }, { aliases: { 'deepseek-flash': 'deepseek-v4.1-flash' } })
  const data = {}
  const store = { get: (k) => structuredClone(data[k]), set: (k, v) => { data[k] = structuredClone(v) } }
  const overrides = createPlanPriceOverrideService({ store })
  overrides.set('deepseek-flash', price(9))
  const snapshot = getEffectivePricing(packaged, undefined, overrides.list())
  expect(snapshot.models['deepseek-flash']).toBeUndefined()
  expect(snapshot.models['deepseek-v4-1-flash']).toMatchObject({ input: 0.148692 })
  expect(snapshot.models['deepseek-v4-1-flash'].own).toBeUndefined()
  expect(overrides.list()['deepseek-flash'].input).toBe(9)

  const record = { timestamp: '2026-12-20T04:00:00Z', model: 'deepseek-flash', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0, source: 'dsh' }
  const subscription = await aggregatePlanCosts('p-any', [record], snapshot, { routed: true })
  expect(subscription.total).toBeCloseTo(0.148692, 9)

  setPricingOverride(snapshot)
  const usage = calculateCosts([{ name: 'deepseek-flash', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }])
  expect(usage.modelCosts.get('deepseek-flash')).toBeCloseTo(0.148692, 9)
  expect(usage.totalCost).toBeCloseTo(subscription.total, 12)

  // 渲染层自己合并到一个别名键上的自填项（own）时也按同一规则跳过
  setPricingOverride({ models: { 'deepseek-flash': { ...price(9), own: true } }, aliases: {} })
  const defensive = calculateCosts([{ name: 'deepseek-flash', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }])
  // 兜底回到打包价格表里 DeepSeek V4.1 Flash 的官方价（人民币价随汇率折算，不写死）
  expect(defensive.modelCosts.get('deepseek-flash')).toBeCloseTo(pricing.models['deepseek-v4-1-flash'].input, 9)
  setPricingOverride(pricing)
})


it('1-4 别名键带点时过滤和计费用同一份归一别名表：跳过自填价后仍按官方价计费，两页合计 8.148692、missingCount 0', async () => {
  const officialDeepseek = price(0.148692, { output: 0.594769, cacheRead: 0.002974, cacheWrite: 0.148692 })
  const officialGpt = price(8, { output: 40, cacheRead: 0.4, cacheWrite: 10 })
  const packaged = base(
    { 'deepseek-v4-1-flash': officialDeepseek, 'gpt-6-3-astra': officialGpt },
    { aliases: { 'deepseek-v4.1-flash-1220': 'deepseek-v4.1-flash' } }
  )
  const data = {}
  const store = { get: (k) => structuredClone(data[k]), set: (k, v) => { data[k] = structuredClone(v) } }
  const overrides = createPlanPriceOverrideService({ store })
  overrides.set('deepseek-v4.1-flash-1220', price(9))
  const snapshot = getEffectivePricing(packaged, undefined, overrides.list())
  expect(snapshot.models['deepseek-v4-1-flash-1220']).toBeUndefined()
  expect(overrides.list()['deepseek-v4-1-flash-1220'].input).toBe(9)
  expect(snapshot.aliases['deepseek-v4-1-flash-1220']).toBe('deepseek-v4.1-flash')

  const records = [
    { timestamp: '2026-12-20T04:00:00Z', model: 'deepseek-v4.1-flash-1220', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0, source: 'dsh' },
    { timestamp: '2026-12-20T04:00:00Z', model: 'gpt-6-3-astra', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0, source: 'codex' },
  ]
  const subscription = await aggregatePlanCosts('p-any', records, snapshot, { routed: true })
  expect(subscription.missingCount).toBe(0)
  expect(subscription.total).toBeCloseTo(8.148692, 9)
  expect(subscription.models.find((m) => m.key === 'deepseek-v4-1-flash').cost).toBeCloseTo(0.148692, 9)

  setPricingOverride(snapshot)
  try {
    const usage = calculateCosts([
      { name: 'deepseek-v4.1-flash-1220', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 },
      { name: 'gpt-6-3-astra', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 },
    ])
    expect(usage.modelCosts.get('deepseek-v4.1-flash-1220')).toBeCloseTo(0.148692, 9)
    expect(usage.totalCost).toBeCloseTo(8.148692, 9)
    expect([...usage.modelCosts.values()].filter((cost) => cost === null)).toEqual([])
  } finally {
    setPricingOverride(pricing)
  }
})
