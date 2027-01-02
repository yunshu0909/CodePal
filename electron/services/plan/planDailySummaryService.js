/**
 * Subscription projection of the shared source/day Token authority.
 * - No independent cache, scanner, timer or pricing logic.
 * - 3.0.0：按套餐清单里的渠道规则把所有来源的明细归到套餐（planRouting），没给清单时退回旧的按来源取。
 * @module services/plan/planDailySummaryService
 */
const { routeRecords, sourcesOfPlan } = require('./planRouting')
const { SOURCE_IDS } = require('./planCatalogService')
const LEGACY_COVERED = ['claude', 'codex', 'dsh']

/** @param {object} deps App-owned common statistics service and plan catalog. @returns {object} Trusted cycle query adapter. */
function createPlanDailySummaryService({ statistics, catalog } = {}) {
  if (!statistics) throw Error('SHARED_STATISTICS_REQUIRED')
  if (!catalog) return { query: (planId, cycle) => statistics.getPlanTokens(planId, cycle) }
  return {
    async query(planId, cycle) {
      const catalogSnapshot = catalog.list()
      const plans = catalogSnapshot.plans
      const plan = plans.find((p) => p.id === planId)
      if (!plan) throw Error('INVALID_PLAN')
      const range = await statistics.getRangeRecords(cycle.start, cycle.end)
      if (range.pending && !range.records.length && !range.presentSources.length)
        return { records: [], pending: true, cutoff: range.cutoff, revision: range.revision }
      const relevant = sourcesOfPlan(plan, SOURCE_IDS)
      if (range.failedSources.some((id) => relevant.includes(id))) throw Error('SOURCE_FAILED')
      // 只有旧总数的日子分不出渠道：用到旧账三家的套餐算不了，只用新来源的套餐照常
      if (range.legacyDays.length && relevant.some((id) => LEGACY_COVERED.includes(id))) throw Error('SOURCE_UNVERIFIABLE')
      const routed = routeRecords(range.records, plans, catalogSnapshot.payg)
      return {
        records: routed.byPlan.get(planId) || [],
        routed: true,
        missingSource: !relevant.some((id) => range.presentSources.includes(id)),
        pending: range.pending,
        cutoff: range.cutoff,
        revision: range.revision,
        metrics: range.metrics,
      }
    },
  }
}
/**
 * 某张卡按渠道规则能归到的最早用量日（北京日期）：给新加的套餐回填历史周期、提示「记录从某天起」（Astra 1-3）。
 * 升级前的 claude / codex 两张卡沿用按来源探测（口径不变）。
 * 历史还没算完时不等：先让后台补，回 undefined（说不准），补好后再问就有。
 * @param {{statistics: object, catalog: object, nowFn?: Function}} deps
 * @returns {(planId: string) => Promise<string|null|undefined>}
 */
function createPlanEarliest({ statistics, catalog, nowFn = () => new Date() }) {
  return async (planId) => {
    if (planId === 'claude' || planId === 'codex') return statistics.getSourceEarliestDate(planId)
    const catalogSnapshot = catalog.list()
    const plans = catalogSnapshot.plans
    if (!plans.some((p) => p.id === planId)) return null
    const start = await statistics.getEarliestDate()
    if (!start) return null
    const today = new Date(nowFn().getTime() + 8 * 3600000).toISOString().slice(0, 10)
    const end = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
    if (start >= end) return null
    const range = await statistics.getRangeRecords(start, end, { wait: false })
    if (range.pending) return undefined
    let first = null
    for (const record of routeRecords(range.records, plans, catalogSnapshot.payg).byPlan.get(planId) || []) {
      const time = Date.parse(record.timestamp)
      if (Number.isFinite(time) && (first === null || time < first)) first = time
    }
    return first === null ? null : new Date(first + 8 * 3600000).toISOString().slice(0, 10)
  }
}
module.exports = { createPlanDailySummaryService, createPlanEarliest }
