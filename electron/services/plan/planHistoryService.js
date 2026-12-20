/**
 * 订阅往期：每期归到这张卡的用量折合（美元）、倍数、第几天回本（3.0.1 定稿说明 §6-5）。
 * - 期列表来自账本每期 start/end/price/estimated；返回的 end 是账本里的真实结束日，只在内部取统计、逐日累加时把本期截到明天（算到今天）。
 * - 每期按北京日期分组，逐日用 aggregatePlanCosts 算折合后累加；全缺价算不出。
 * - 来源失败照算倍数；旧总数日子分不出归属时本期/往期标 unverifiable 并置空。
 * - 已结束的往期结果按「卡/周期/路由/价格/已发布日条目版本」做内存缓存；本期每次照算；同卡并发请求共用一次计算。
 * @module services/plan/planHistoryService
 */
const { beijingDate } = require('./planCycleService')
const { routeRecords, sourcesOfPlan } = require('./planRouting')
const { SOURCE_IDS } = require('./planCatalogService')
const { aggregatePlanCosts, getEffectivePricing } = require('./planUsageService')

const DAY_MS = 86400000
const LEGACY_COVERED = ['claude', 'codex', 'dsh']
const STABLE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/
const stableCode = (value) => (typeof value === 'string' && STABLE_CODE.test(value) ? value : 'UNKNOWN')

/** @param {string} date YYYY-MM-DD @returns {string} 下一天 */
const addDay = (date) => new Date(Date.parse(date + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10)
/** @param {string} start @param {string} day @returns {number} 从这期第 1 天起算的第几天 */
const dayIndex = (start, day) => Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / DAY_MS) + 1
/** @param {unknown} timestamp @returns {string|null} 北京日期 */
function recordDay(timestamp) {
  const time = Date.parse(timestamp)
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : null
}

/** 键顺序稳定的 JSON，避免同内容不同对象键序导致缓存误失效 */
function canonicalStringify(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']'
  return '{' + Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => JSON.stringify(key) + ':' + canonicalStringify(value[key]))
    .join(',') + '}'
}

/** 价格指纹：价格表 version + 全部模型/别名（用户自填价以 own 模型写进 models）/ 汇率 */
function pricingFingerprint(pricing) {
  return canonicalStringify({
    version: pricing?.version ?? null,
    exchangeRate: pricing?.exchangeRate ?? null,
    aliases: pricing?.aliases ?? {},
    models: pricing?.models ?? {},
  })
}

/** 路由指纹：这张卡的 routes + 全局 payg 列表 */
function routingFingerprint(plan, catalogSnapshot) {
  return canonicalStringify({
    routes: Array.isArray(plan?.routes) ? plan.routes : [],
    payg: Array.isArray(catalogSnapshot?.payg) ? catalogSnapshot.payg : [],
  })
}

/** 已结束期的静态缓存键：卡 + 周期要素 + 路由指纹 + 价格指纹 */
function endedCycleKey(planId, cycle, plan, routeFp, pricingFp) {
  return canonicalStringify({
    planId,
    id: cycle.id ?? null,
    start: cycle.start,
    end: cycle.end,
    price: cycle.price ?? null,
    currency: plan.currency ?? null,
    estimated: cycle.estimated === true,
    routes: routeFp,
    pricing: pricingFp,
  })
}

/** 没有 getPublishedRangeVersion 的替身统计：用 range 自身形状算一个稳定版本 */
function rangeVersionFallback(range) {
  return canonicalStringify({
    revision: range?.revision ?? null,
    cutoff: range?.cutoff ?? null,
    pending: range?.pending === true,
    failedSources: range?.failedSources ?? [],
    failedReasons: range?.failedReasons ?? {},
    legacyDays: range?.legacyDays ?? [],
    records: (range?.records || []).map((r) => [
      r.timestamp,
      r.model,
      r.provider ?? null,
      r.source ?? null,
      r.input,
      r.output,
      r.cacheRead,
      r.cacheCreate,
    ]),
  })
}

/**
 * 一段区间里这张卡用到的来源中，哪些读失败了。
 * 兼容 range.failedSources 是来源 id 或带 id/code/path 的对象；原因优先取 range.failedReasons[id]。
 * @param {object} range @param {string[]} relevant
 * @returns {Array<{id: string, code: string, path: string}>}
 */
function failedOf(range, relevant) {
  const list = Array.isArray(range?.failedSources) ? range.failedSources : []
  const details = new Map()
  const ids = []
  for (const item of list) {
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.id : null
    if (typeof id !== 'string' || !relevant.includes(id) || ids.includes(id)) continue
    ids.push(id)
    details.set(id, typeof item === 'object' ? item : {})
  }
  const reasons = range?.failedReasons && typeof range.failedReasons === 'object' ? range.failedReasons : {}
  return ids.map((id) => {
    const detail = details.get(id) || {}
    const reason = reasons[id]
    let code = stableCode(detail.code)
    let path = ''
    if (typeof detail.path === 'string') path = detail.path
    if (typeof reason === 'string' && reason) code = stableCode(reason)
    else if (reason && typeof reason === 'object') {
      if (typeof reason.code === 'string' && reason.code) code = stableCode(reason.code)
      if (typeof reason.path === 'string') path = reason.path
    }
    return { id, code, path }
  })
}

/**
 * @param {{ledger: object, catalog: object, statistics: object, pricingFn?: Function, nowFn?: Function, aggregateCostsFn?: Function}} deps
 * @returns {(planId: string) => Promise<{planId: string, cycles: Array<object>}>}
 */
function createPlanHistory({
  ledger,
  catalog,
  statistics,
  pricingFn = getEffectivePricing,
  nowFn = () => new Date(),
  aggregateCostsFn = aggregatePlanCosts,
}) {
  // 只在内存：planId -> Map<endedCycleKey, { version, result }>
  const cacheByPlan = new Map()
  // 同一 planId 并发请求去重：planId -> 进行中的 Promise
  const inFlight = new Map()

  async function publishedVersion(start, end) {
    if (typeof statistics?.getPublishedRangeVersion !== 'function') return null
    try {
      const version = await statistics.getPublishedRangeVersion(start, end)
      return typeof version === 'string' && version ? version : null
    } catch {
      return null
    }
  }

  async function fetchRange(cycle, clipEnd) {
    return clipEnd > cycle.start
      ? statistics.getRangeRecords(cycle.start, clipEnd)
      : { records: [], failedSources: [], legacyDays: [] }
  }

  async function computeCycleResult({
    planId,
    plan,
    cycle,
    current,
    clipEnd,
    catalogSnapshot,
    pricing,
    exchangeRate,
    relevant,
    range,
  }) {
    const routed = routeRecords(range?.records || [], catalogSnapshot.plans || [], catalogSnapshot.payg).byPlan.get(planId) || []
    const byDay = new Map()
    for (const record of routed) {
      const day = recordDay(record.timestamp)
      if (!day || day < cycle.start || day >= clipEnd) continue
      const list = byDay.get(day)
      if (list) list.push(record)
      else byDay.set(day, [record])
    }
    let value = 0
    let hasPriced = false
    let hasMissing = false
    const missing = new Set()
    const dailyCosts = []
    for (const day of [...byDay.keys()].sort()) {
      const costs = await aggregateCostsFn(planId, byDay.get(day), pricing, { routed: true })
      const models = Array.isArray(costs.models) ? costs.models : []
      if (models.some((model) => model.cost !== null)) hasPriced = true
      for (const model of models) {
        if (model.cost !== null) continue
        hasMissing = true
        if (typeof model.name === 'string' && model.name) missing.add(model.name)
      }
      if (typeof costs.total === 'number') value += costs.total
      dailyCosts.push({ day, cost: typeof costs.total === 'number' ? costs.total : 0 })
    }
    // 全缺价：这期算不出折合，倍数也就算不出
    let valueUSD = hasMissing && !hasPriced ? null : value
    let feeUSD = null
    if (typeof cycle.price === 'number' && Number.isFinite(cycle.price) && cycle.price > 0) {
      if (plan.currency === 'USD') feeUSD = cycle.price
      else if (plan.currency === 'CNY' && exchangeRate !== null) feeUSD = cycle.price / exchangeRate
    }
    let multiplier = valueUSD !== null && feeUSD !== null && feeUSD > 0 ? valueUSD / feeUSD : null
    let breakevenDay = null
    if (valueUSD !== null && feeUSD !== null && feeUSD > 0) {
      let cumulative = 0
      for (const { day, cost } of dailyCosts) {
        cumulative += cost
        const ordinal = dayIndex(cycle.start, day)
        if (ordinal >= 1 && cumulative + 1e-9 >= feeUSD) {
          breakevenDay = ordinal
          break
        }
      }
    }
    const failedSources = failedOf(range, relevant)
    // 只存旧总数的日子分不出归属；用到旧三家的卡这期不可核验
    const unverifiable =
      Array.isArray(range?.legacyDays) && range.legacyDays.length > 0 && relevant.some((id) => LEGACY_COVERED.includes(id))
    if (unverifiable) {
      valueUSD = null
      multiplier = null
      breakevenDay = null
    }
    // 这期还有日子没统计完：先返回待统计状态，三个数值置空，等下一轮统计后再算
    const pending = range?.pending === true
    if (pending) {
      valueUSD = null
      multiplier = null
      breakevenDay = null
    }
    return {
      id: cycle.id,
      start: cycle.start,
      end: cycle.end,
      price: cycle.price,
      currency: plan.currency,
      estimated: cycle.estimated === true,
      current,
      valueUSD,
      multiplier,
      breakevenDay,
      missingModels: [...missing],
      failedSources,
      ...(unverifiable ? { unverifiable: true } : {}),
      ...(pending ? { pending: true } : {}),
      exchangeRate,
    }
  }

  async function compute(planId) {
    const snapshot = await ledger.readLedger(planId)
    const catalogSnapshot = catalog.list()
    const plans = catalogSnapshot.plans || []
    // 切卡/删卡清理：catalog 里已经不存在的卡，缓存整卡丢弃
    const catalogIds = new Set(plans.map((plan) => plan.id))
    for (const cachedPlanId of [...cacheByPlan.keys()]) {
      if (!catalogIds.has(cachedPlanId)) cacheByPlan.delete(cachedPlanId)
    }
    const plan = plans.find((item) => item.id === planId)
    if (!plan) {
      cacheByPlan.delete(planId)
      throw Error('INVALID_PLAN')
    }
    const cycles = snapshot?.plan?.cycles
    if (!Array.isArray(cycles) || !cycles.length) {
      cacheByPlan.delete(planId)
      return { planId, cycles: [] }
    }
    const pricing = pricingFn() || {}
    const exchangeRate = Number.isFinite(pricing.exchangeRate) && pricing.exchangeRate > 0 ? pricing.exchangeRate : null
    const today = beijingDate(new Date(nowFn()))
    const tomorrow = addDay(today)
    const ordered = [...cycles].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
    const relevant = sourcesOfPlan(plan, SOURCE_IDS)
    const routeFp = routingFingerprint(plan, catalogSnapshot)
    const pricingFp = pricingFingerprint(pricing)
    const planCache = cacheByPlan.get(planId) || new Map()
    cacheByPlan.set(planId, planCache)
    const liveKeys = new Set()
    const result = []
    for (let index = 0; index < ordered.length; index++) {
      const cycle = ordered[index]
      const current = index === ordered.length - 1
      // 对外返回账本里这一期真实的结束日；内部取统计和逐日累加才截到明天（算到今天）
      const end = cycle.end
      const clipEnd = current && cycle.end > tomorrow ? tomorrow : cycle.end
      if (current) {
        // 本期每次照算，不进缓存
        const range = await fetchRange(cycle, clipEnd)
        result.push(await computeCycleResult({
          planId, plan, cycle, current, clipEnd, catalogSnapshot, pricing, exchangeRate, relevant, range,
        }))
        continue
      }
      const baseKey = endedCycleKey(planId, cycle, plan, routeFp, pricingFp)
      liveKeys.add(baseKey)
      let version = await publishedVersion(cycle.start, clipEnd)
      const cached = planCache.get(baseKey)
      if (version && cached && cached.version === version) {
        result.push(cached.result)
        continue
      }
      let range = null
      if (!version) {
        // 没有已发布条目版本（替身统计或快照缺该日）时先取 range，用 range 稳定形状做键
        range = await fetchRange(cycle, clipEnd)
        version = rangeVersionFallback(range)
        const fallbackCached = planCache.get(baseKey)
        if (fallbackCached && fallbackCached.version === version) {
          result.push(fallbackCached.result)
          continue
        }
      }
      if (!range) range = await fetchRange(cycle, clipEnd)
      const cycleResult = await computeCycleResult({
        planId, plan, cycle, current, clipEnd, catalogSnapshot, pricing, exchangeRate, relevant, range,
      })
      // getRangeRecords 可能刚补齐快照：重新取一次已发布日条目版本，保证下次能命中真实版本
      if (version) {
        const after = await publishedVersion(cycle.start, clipEnd)
        if (after) version = after
      } else {
        const after = await publishedVersion(cycle.start, clipEnd)
        version = after || version
      }
      planCache.set(baseKey, { version, result: cycleResult })
      result.push(cycleResult)
    }
    // 同一张卡旧周期/旧价格/旧路由的条目一并清掉，容量只剩卡数 × 当前期数
    for (const key of [...planCache.keys()]) if (!liveKeys.has(key)) planCache.delete(key)
    return { planId, cycles: result }
  }

  function history(planId) {
    const existing = inFlight.get(planId)
    if (existing) return existing
    let tracked
    const pending = compute(planId)
    tracked = pending.finally(() => {
      if (inFlight.get(planId) === tracked) inFlight.delete(planId)
    })
    inFlight.set(planId, tracked)
    return tracked
  }

  return history
}

module.exports = { createPlanHistory }