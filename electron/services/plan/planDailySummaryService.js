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
      const plans = catalog.list().plans
      const plan = plans.find((p) => p.id === planId)
      if (!plan) throw Error('INVALID_PLAN')
      const range = await statistics.getRangeRecords(cycle.start, cycle.end)
      if (range.pending && !range.records.length && !range.presentSources.length)
        return { records: [], pending: true, cutoff: range.cutoff, revision: range.revision }
      const relevant = sourcesOfPlan(plan, SOURCE_IDS)
      if (range.failedSources.some((id) => relevant.includes(id))) throw Error('SOURCE_FAILED')
      // 只有旧总数的日子分不出渠道：用到旧账三家的套餐算不了，只用新来源的套餐照常
      if (range.legacyDays.length && relevant.some((id) => LEGACY_COVERED.includes(id))) throw Error('SOURCE_UNVERIFIABLE')
      const routed = routeRecords(range.records, plans)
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
module.exports = { createPlanDailySummaryService }
