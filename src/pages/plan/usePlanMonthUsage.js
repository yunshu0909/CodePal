/**
 * 没填订阅费的卡（P-03）显示「本月 / 本期已用多少、折合约多少」。
 * 用量来自接口 A `aggregateUsageCalendar` 的 per-source 明细，折合用当天生效价 `calculateCosts`。
 * @module pages/plan/usePlanMonthUsage
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { calculateCosts } from '../../store/costCalculator'
import { pageMemory, useRemember } from '../../store/pageMemory'
import { familyOf } from './channels'

const SOURCE_FAMILIES = {
  claude: ['anthropic'],
  codex: ['openai'],
  agy: ['google'],
  kimi: ['moonshot'],
  minimax: ['minimax'],
}
const PROVIDER_SOURCES = {
  anthropic: ['claude'],
  openai: ['codex'],
  google: ['agy'],
  moonshot: ['kimi'],
  minimax: ['minimax'],
  zhipu: ['zcode', 'codepal', 'dsh'],
  baiduqianfan: ['zcode', 'codepal', 'dsh'],
  bailian: ['zcode', 'codepal', 'dsh', 'kimi', 'minimax'],
  volcengine: ['zcode', 'codepal', 'dsh'],
  deepseek: ['dsh', 'codepal'],
}
const modelKey = (model) => String(model || '').trim().toLowerCase().replace(/[\s.]+/g, '-')

/** @param {object} route @param {string} sourceId @returns {boolean} */
function routeMatchesSource(route, sourceId) {
  if (!route) return false
  if (route.source && route.source !== sourceId) return false
  if (!route.source && !route.provider && !route.modelPrefix) return false
  if (route.provider) {
    const fam = familyOf(route.provider)
    if (SOURCE_FAMILIES[sourceId]) return SOURCE_FAMILIES[sourceId].includes(fam)
    return (PROVIDER_SOURCES[fam] || []).includes(sourceId)
  }
  return true
}
/** @param {object} route @param {string} sourceId @param {string} model @returns {boolean} */
function routeAllowsModel(route, sourceId, model) {
  if (!routeMatchesSource(route, sourceId)) return false
  if (!route.modelPrefix) return true
  return modelKey(model).startsWith(modelKey(route.modelPrefix))
}
/**
 * 把日历里这张卡对应来源的用量按日期筛出来，算 Token 和折合美元。
 * @param {object|null} calendar aggregateUsageCalendar data @param {object} plan @param {string} start YYYY-MM-DD 含 @returns {{tokens: number, cost: number|null}}
 */
export function summarizePlanUsage(calendar, plan, start, end = null) {
  const routes = Array.isArray(plan?.routes) ? plan.routes : []
  let tokens = 0
  let cost = 0
  let hasCost = false
  const days = calendar?.days && typeof calendar.days === 'object' ? calendar.days : {}
  for (const [date, day] of Object.entries(days)) {
    if (!date || date < start) continue
    if (end && date > end) continue
    if (!day || day.status !== 'ready' || !day.sources) continue
    const models = new Map()
    for (const [sourceId, src] of Object.entries(day.sources)) {
      if (!src) continue
      const sourceModels = src.models && typeof src.models === 'object' ? src.models : {}
      let matchedAnyModel = false
      for (const [name, counts] of Object.entries(sourceModels)) {
        if (!routes.some((route) => routeAllowsModel(route, sourceId, name))) continue
        matchedAnyModel = true
        const row = models.get(name) || { name, input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }
        const input = Number(counts?.input) || 0
        const output = Number(counts?.output) || 0
        const cacheRead = Number(counts?.cacheRead) || 0
        const cacheCreate = Number(counts?.cacheCreate) || 0
        row.input += input
        row.output += output
        row.cacheRead += cacheRead
        row.cacheCreate += cacheCreate
        models.set(name, row)
        const total = Number(counts?.total) || input + output + cacheRead + cacheCreate
        tokens += Math.max(0, total)
      }
      if (!matchedAnyModel && !Object.keys(sourceModels).length && Number(src.total) > 0) {
        if (routes.some((route) => routeAllowsModel(route, sourceId, ''))) tokens += Number(src.total) || 0
      }
    }
    if (models.size) {
      const result = calculateCosts([...models.values()], date)
      if (typeof result.totalCost === 'number' && Number.isFinite(result.totalCost)) {
        cost += result.totalCost
        hasCost = true
      }
    }
  }
  if (!tokens) return { tokens: 0, cost: 0 }
  return { tokens, cost: hasCost ? cost : null }
}
function beijingMonthOffset(offset) {
  const today = new Date(Date.now() + 8 * 3600000)
  const y = today.getUTCFullYear()
  const m = today.getUTCMonth() + 1
  const base = new Date(Date.UTC(y, m - 1 + offset, 1))
  return `${base.getUTCFullYear()}-${String(base.getUTCMonth() + 1).padStart(2, '0')}`
}
/**
 * @param {number} [statsRevision] @param {number} [priceRevision]
 * @param {{ready?: boolean, needsPreviousMonth?: boolean}} [options] ready=false 时等卡片读完再取；只有需要上月明细时才多取上月
 * @returns {{data: object|null, loading: boolean}} 合并本月（及需要时的上月）的 aggregateUsageCalendar 数据
 */
export default function usePlanMonthUsage(statsRevision = 0, priceRevision = 0, { ready = true, needsPreviousMonth = false } = {}) {
  const hasApi = typeof window !== 'undefined' && typeof window.electronAPI?.aggregateUsageCalendar === 'function'
  const memory = pageMemory('plan-month-usage')
  const [state, setState] = useState(() => {
    const recalled = memory.value ?? null
    return { data: recalled, loading: hasApi && recalled == null }
  })
  useRemember(memory, state.data)
  const alive = useRef(true)
  const ticket = useRef(0)
  const currentMonth = beijingMonthOffset(0)
  const previousMonth = beijingMonthOffset(-1)
  const read = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.aggregateUsageCalendar !== 'function') {
      setState({ data: null, loading: false })
      return
    }
    const my = ++ticket.current
    setState((old) => ({ ...old, loading: old.data == null }))
    try {
      const [currentResult, previousResult] = await Promise.all([
        Promise.resolve(api.aggregateUsageCalendar({ month: currentMonth })),
        needsPreviousMonth
          ? Promise.resolve(api.aggregateUsageCalendar({ month: previousMonth }))
          : Promise.resolve(null),
      ])
      if (!alive.current || my !== ticket.current) return
      const currentData = currentResult?.success ? currentResult.data : null
      const previousData = previousResult?.success ? previousResult.data : null
      const base = currentData || previousData
      if (!base) {
        setState((old) => ({ ...old, loading: false }))
        return
      }
      const days = {
        ...(previousData?.days && typeof previousData.days === 'object' ? previousData.days : {}),
        ...(currentData?.days && typeof currentData.days === 'object' ? currentData.days : {}),
      }
      setState({ data: { ...base, days }, loading: false })
    } catch {
      if (!alive.current || my !== ticket.current) return
      setState((old) => ({ ...old, loading: false }))
    }
  }, [currentMonth, previousMonth, needsPreviousMonth])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      ticket.current += 1
    }
  }, [])
  useEffect(() => {
    if (!ready) return
    void read()
  }, [read, statsRevision, priceRevision, ready])
  return state
}