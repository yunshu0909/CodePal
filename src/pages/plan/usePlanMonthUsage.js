/**
 * 没填订阅费的卡（P-03）显示「本月 / 本期已用多少、折合约多少」。
 * 用量来自接口 A `aggregateUsageCalendar` 的 per-source 明细，折合用当天生效价 `calculateCosts`。
 * @module pages/plan/usePlanMonthUsage
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { calculateCosts } from '../../store/costCalculator'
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
/**
 * 日历里落在本期范围内、且与这张卡路由相关的失败来源。
 * @param {object|null} calendar aggregateUsageCalendar data @param {object} plan @param {string} start YYYY-MM-DD 含 @param {string|null} [end] YYYY-MM-DD 含
 * @returns {Array<{id: string, code?: string, path?: string}>}
 */
export function failedSourcesForPlan(calendar, plan, start, end = null) {
  const routes = Array.isArray(plan?.routes) ? plan.routes : []
  const days = calendar?.days && typeof calendar.days === 'object' ? calendar.days : {}
  const found = []
  const seen = new Set()
  for (const [date, day] of Object.entries(days)) {
    if (!date || date < start) continue
    if (end && date > end) continue
    const failed = Array.isArray(day?.failedSources) ? day.failedSources : []
    for (const item of failed) {
      if (!item?.id) continue
      if (!routes.some((route) => routeMatchesSource(route, item.id))) continue
      const key = `${item.id}|${item.code || ''}|${item.path || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      found.push(item)
    }
  }
  return found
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
 * @param {{needsPreviousMonth?: boolean}} [options] 只有没填订阅费卡的本期起点在上月时，才在确认后再补取上月
 * @returns {{current: {month: string, status: string, data: object|null}, previous: {month: string, status: string, data: object|null}, refresh: Function}} 本月与上月各自独立的结果
 */
export default function usePlanMonthUsage(statsRevision = 0, priceRevision = 0, { needsPreviousMonth = false } = {}) {
  const hasApi = typeof window !== 'undefined' && typeof window.electronAPI?.aggregateUsageCalendar === 'function'
  const currentMonth = beijingMonthOffset(0)
  const previousMonth = beijingMonthOffset(-1)
  const [retryTick, setRetryTick] = useState(0)
  const refresh = useCallback(() => setRetryTick((value) => value + 1), [])
  const refreshKey = `${currentMonth}|${previousMonth}|${statsRevision}|${priceRevision}|${retryTick}`
  const [state, setState] = useState(() => ({
    current: null,
    previous: null,
    pendingCurrent: hasApi,
    pendingPrevious: false,
  }))
  const alive = useRef(true)
  const currentTicket = useRef(0)
  const previousTicket = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      currentTicket.current += 1
      previousTicket.current += 1
    }
  }, [])
  // 先立即取本月，不等待任何付费卡的用量查询
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.aggregateUsageCalendar !== 'function') {
      setState((old) => ({
        ...old,
        current: { month: currentMonth, key: refreshKey, data: null, error: true },
        pendingCurrent: false,
      }))
      return
    }
    const my = ++currentTicket.current
    setState((old) => ({ ...old, pendingCurrent: true }))
    Promise.resolve(api.aggregateUsageCalendar({ month: currentMonth }))
      .then((result) => {
        if (!alive.current || my !== currentTicket.current) return
        const data = result?.success && result.data && typeof result.data === 'object' ? result.data : null
        setState((old) => ({
          ...old,
          pendingCurrent: false,
          current: { month: currentMonth, key: refreshKey, data, error: !data },
        }))
      })
      .catch(() => {
        if (!alive.current || my !== currentTicket.current) return
        setState((old) => ({
          ...old,
          pendingCurrent: false,
          current: { month: currentMonth, key: refreshKey, data: null, error: true },
        }))
      })
  }, [currentMonth, refreshKey])
  // 确认本期起点在上月后再补取上月；按月份单独保存成功 / 失败，不影响本月结果
  useEffect(() => {
    if (!needsPreviousMonth) {
      previousTicket.current += 1
      setState((old) => (old.previous === null && !old.pendingPrevious ? old : { ...old, previous: null, pendingPrevious: false }))
      return
    }
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.aggregateUsageCalendar !== 'function') return
    const my = ++previousTicket.current
    setState((old) => ({ ...old, pendingPrevious: true }))
    Promise.resolve(api.aggregateUsageCalendar({ month: previousMonth }))
      .then((result) => {
        if (!alive.current || my !== previousTicket.current) return
        const data = result?.success && result.data && typeof result.data === 'object' ? result.data : null
        setState((old) => ({
          ...old,
          pendingPrevious: false,
          previous: { month: previousMonth, key: refreshKey, data, error: !data },
        }))
      })
      .catch(() => {
        if (!alive.current || my !== previousTicket.current) return
        setState((old) => ({
          ...old,
          pendingPrevious: false,
          previous: { month: previousMonth, key: refreshKey, data: null, error: true },
        }))
      })
  }, [needsPreviousMonth, previousMonth, refreshKey])
  const currentEntry = state.current?.month === currentMonth ? state.current : null
  const previousEntry = state.previous?.month === previousMonth ? state.previous : null
  const currentStatus = !hasApi
    ? 'idle'
    : currentEntry?.data
      ? 'ok'
      : state.pendingCurrent
        ? 'loading'
        : currentEntry
          ? 'error'
          : 'loading'
  const previousStatus = !hasApi || !needsPreviousMonth
    ? 'idle'
    : previousEntry?.data
      ? 'ok'
      : state.pendingPrevious
        ? 'loading'
        : previousEntry
          ? 'error'
          : 'loading'
  return {
    current: { month: currentMonth, status: currentStatus, data: currentEntry?.data ?? null },
    previous: { month: previousMonth, status: previousStatus, data: previousEntry?.data ?? null },
    refresh,
  }
}
