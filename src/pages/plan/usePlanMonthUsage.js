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
export function summarizePlanUsage(calendar, plan, start) {
  const routes = Array.isArray(plan?.routes) ? plan.routes : []
  let tokens = 0
  let cost = 0
  let hasCost = false
  const days = calendar?.days && typeof calendar.days === 'object' ? calendar.days : {}
  for (const [date, day] of Object.entries(days)) {
    if (!date || date < start) continue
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
/** @param {number} [statsRevision] @returns {object|null} aggregateUsageCalendar data */
export default function usePlanMonthUsage(statsRevision = 0) {
  const [data, setData] = useState(null)
  const alive = useRef(true)
  const ticket = useRef(0)
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
  const read = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.aggregateUsageCalendar !== 'function') return
    const my = ++ticket.current
    try {
      const result = await api.aggregateUsageCalendar({ month })
      if (!alive.current || my !== ticket.current) return
      if (result?.success) setData(result.data || null)
    } catch {}
  }, [month])
  useEffect(() => {
    alive.current = true
    void read()
    return () => {
      alive.current = false
      ticket.current += 1
    }
  }, [read, statsRevision])
  return data
}