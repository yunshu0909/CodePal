/**
 * 订阅往期：每期归到这张卡的用量折合（美元）、倍数、第几天回本（3.0.1 定稿说明 §6-5）。
 * - 期列表来自账本每期 start/end/price/estimated；返回的 end 是账本里的真实结束日，只在内部取统计、逐日累加时把本期截到明天（算到今天）。
 * - 每期按北京日期分组，逐日用 aggregatePlanCosts 算折合后累加；全缺价算不出。
 * - 来源失败照算倍数；旧总数日子分不出归属时本期/往期标 unverifiable 并置空。
 * - 本期等它算好；往期没算好的先标 pending，后台从近到远补，补好一段通知页面再来问。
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
 * @param {{ledger: object, catalog: object, statistics: object, pricingFn?: Function, nowFn?: Function, searchingFn?: Function}} deps
 *   searchingFn(planId)：还没找到这张卡最早用到哪天，往期可能还没列全
 * @returns {(planId: string) => Promise<{planId: string, cycles: Array<object>, searching?: true}>}
 */
function createPlanHistory({ ledger, catalog, statistics, pricingFn = getEffectivePricing, nowFn = () => new Date(), searchingFn = () => false }) {
  return async (planId) => {
    const snapshot = await ledger.readLedger(planId)
    const catalogSnapshot = catalog.list()
    const plan = (catalogSnapshot.plans || []).find((item) => item.id === planId)
    if (!plan) throw Error('INVALID_PLAN')
    const cycles = snapshot?.plan?.cycles
    if (!Array.isArray(cycles) || !cycles.length) return { planId, cycles: [] }
    const pricing = pricingFn() || {}
    const exchangeRate = Number.isFinite(pricing.exchangeRate) && pricing.exchangeRate > 0 ? pricing.exchangeRate : null
    const today = beijingDate(new Date(nowFn()))
    const tomorrow = addDay(today)
    const ordered = [...cycles].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
    const relevant = sourcesOfPlan(plan, SOURCE_IDS)
    const isCurrent = (index) => index === ordered.length - 1
    // 对外返回账本里这一期真实的结束日；内部取统计和逐日累加才截到明天（算到今天）
    const clipEndOf = (index) => (isCurrent(index) && ordered[index].end > tomorrow ? tomorrow : ordered[index].end)
    // 本期先要；往期从近的要起，后台也就先补近的
    const ranges = []
    for (let index = ordered.length - 1; index >= 0; index--) {
      const { start } = ordered[index]
      const clipEnd = clipEndOf(index)
      ranges[index] =
        clipEnd > start
          ? await statistics.getRangeRecords(start, clipEnd, { wait: isCurrent(index) })
          : { records: [], failedSources: [], legacyDays: [] }
    }
    const result = []
    for (let index = 0; index < ordered.length; index++) {
      const cycle = ordered[index]
      const current = isCurrent(index)
      const end = cycle.end
      const clipEnd = clipEndOf(index)
      const range = ranges[index]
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
        const costs = await aggregatePlanCosts(planId, byDay.get(day), pricing, { routed: true })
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
      result.push({
        id: cycle.id,
        start: cycle.start,
        end,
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
      })
    }
    return { planId, cycles: result, ...(searchingFn(planId) ? { searching: true } : {}) }
  }
}

module.exports = { createPlanHistory }