/** Presentation helpers for the usage monitor page: dates, sources, prices and month mixes. @module pages/usage/usageView */
import { normalizeClaudeModelName } from '../../../electron/services/modelAlias.mjs'
import { calculateCosts } from '../../store/costCalculator'

/** Source id → display name and chart colour, identical to the shared interface table. */
export const SOURCE_META = {
  claude: { name: 'Claude Code', color: 'var(--tool-claude)' },
  codex: { name: 'Codex', color: 'var(--tool-codex)' },
  agy: { name: 'Antigravity', color: 'var(--m4)' },
  dsh: { name: 'DeepSeek Harness', color: 'var(--m3)' },
  zcode: { name: 'ZCode', color: 'var(--fg-4)' },
  kimi: { name: 'Kimi Code', color: 'var(--m1)' },
  minimax: { name: 'MiniMax Code', color: 'var(--m5)' },
  codepal: { name: 'CodePal 后台调用', color: 'var(--fg-3)' },
  legacy: { name: '旧版统计（分不出工具）', color: 'var(--fg-3)' },
}

/** Stacked bar and legend order (bottom → top). */
export const SOURCE_ORDER = ['claude', 'codex', 'agy', 'dsh', 'zcode', 'kimi', 'minimax', 'codepal']

/** Empty-state supported tool list. */
export const SUPPORTED_TOOLS = [
  'Claude Code',
  'Codex',
  'Antigravity',
  'ZCode',
  'Kimi Code',
  'MiniMax Code',
  'DeepSeek Harness',
]

const MODEL_COLORS = ['var(--m0)', 'var(--m1)', 'var(--m2)', 'var(--m3)', 'var(--m4)', 'var(--m5)']

/** Width of the missing-price popover in px, matching the stylesheet. */
export const PRICE_POPOVER_WIDTH = 300

/**
 * Clamp the anchored price popover inside the card and center its arrow on the trigger button.
 * @param {{cardLeft:number,cardRight:number,buttonLeft:number,buttonRight:number,width?:number,margin?:number,arrowPadding?:number}} layout
 * @returns {{left:number,width:number,arrowLeft:number}} viewport-space left, width and arrow center from popover left
 */
export function clampPricePopover({ cardLeft, cardRight, buttonLeft, buttonRight, width = PRICE_POPOVER_WIDTH, margin = 0, arrowPadding = 12 }) {
  const available = Math.max(0, cardRight - cardLeft - margin * 2)
  const popWidth = Math.min(width, available)
  const minLeft = cardLeft + margin
  const maxLeft = cardRight - popWidth - margin
  const preferred = buttonRight + 6 - popWidth
  const left = maxLeft >= minLeft ? Math.min(Math.max(preferred, minLeft), maxLeft) : minLeft
  const buttonCenter = (buttonLeft + buttonRight) / 2
  const pad = Math.min(arrowPadding, popWidth / 2)
  const arrowLeft = Math.min(Math.max(buttonCenter - left, pad), Math.max(pad, popWidth - pad))
  return { left, width: popWidth, arrowLeft }
}

/** @param {string} id @returns {string} */
export function sourceName(id) {
  return SOURCE_META[id]?.name || String(id)
}

/** @param {string} id @returns {string} */
export function sourceColor(id) {
  return SOURCE_META[id]?.color || 'var(--fg-3)'
}

/** @param {string} name @returns {string} */
export function modelDisplayName(name) {
  return normalizeClaudeModelName(name)
}

/** Dollar amount in the design format: hundreds rounded with separators, dollars integer, cents two decimals. @param {number|null|undefined} value @returns {string} */
export function formatUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--'
  if (value >= 100) return '$' + Math.round(value).toLocaleString('en-US')
  if (value >= 1) return '$' + value.toFixed(0)
  return '$' + value.toFixed(2)
}

/** @param {object} models @returns {Array<object>} */
export function modelEntries(models) {
  return Object.entries(models || {}).map(([name, value]) => ({ name, ...(value || {}) }))
}

/** @param {object|undefined} day @param {string} date @returns {number|null} */
export function dayCost(day, date) {
  return calculateCosts(modelEntries(day?.models), date).totalCost
}

/** Models in a day that have use but no API price on that date. @param {object|undefined} day @param {string} date @returns {Array<{key:string,name:string,total:number}>} */
export function dayMissingModels(day, date) {
  const models = day?.models || {}
  const entries = modelEntries(models)
  if (!entries.length) return []
  const { modelCosts } = calculateCosts(entries, date)
  return entries
    .filter((entry) => (Number(models[entry.name]?.total) || 0) > 0 && modelCosts.get(entry.name) === null)
    .map((entry) => ({
      key: entry.name,
      name: modelDisplayName(entry.name),
      total: Number(models[entry.name]?.total) || 0,
    }))
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
}

/** Source value in the shared day shape (object with total/models), tolerant of legacy numeric totals. @param {unknown} value @returns {number} */
export function sourceTotal(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (!value || typeof value !== 'object') return 0
  if (Number.isFinite(value.total)) return value.total
  return Object.values(value.models || {}).reduce((sum, model) => sum + (Number(model?.total) || 0), 0)
}

/** @param {unknown} value @returns {Record<string, object>} */
export function sourceModels(value) {
  return value && typeof value === 'object' && value.models && typeof value.models === 'object' ? value.models : {}
}

/** Today card rows sorted by tokens. @param {object|undefined} day @returns {Array<object>} */
export function daySourceRows(day) {
  return Object.entries(day?.sources || {})
    .map(([id, value]) => ({
      id,
      name: sourceName(id),
      color: sourceColor(id),
      total: sourceTotal(value),
    }))
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
}

/** Bottom-to-top stacked bar segments for one day. @param {object|undefined} day @returns {Array<object>} */
export function daySourceSegments(day) {
  const entries = Object.entries(day?.sources || {}).filter(([, value]) => sourceTotal(value) > 0)
  const position = (id) => {
    const index = SOURCE_ORDER.indexOf(id)
    return index < 0 ? SOURCE_ORDER.length : index
  }
  return entries
    .sort((a, b) => position(a[0]) - position(b[0]) || a[0].localeCompare(b[0]))
    .map(([id, value]) => ({
      id,
      color: sourceColor(id),
      total: sourceTotal(value),
    }))
}

/** Failure reason built from the shared interface code/path. @param {{code?:string,path?:string}|undefined} failure @returns {string} */
export function failedReason(failure) {
  const code = failure?.code
  if (code === 'EACCES' || code === 'EPERM') return `没有权限读 ${failure?.path || ''}`.trimEnd()
  return `读取出错（${code || '未知'}）`
}

/** @param {string} key YYYY-MM-DD @param {number} delta @returns {string} */
export function shiftDayKey(key, delta) {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + delta))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

/** @param {string} key YYYY-MM-DD @returns {string} 12月20日 */
export function dateLabel(key) {
  const [, month, day] = key.split('-').map(Number)
  return `${month}月${day}日`
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** @param {string} key YYYY-MM-DD @returns {string} */
export function weekdayLabel(key) {
  const [year, month, day] = key.split('-').map(Number)
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
}

/** @param {string|undefined|null} value ISO timestamp @returns {string} Beijing HH:MM */
export function beijingTime(value) {
  const date = value ? new Date(value) : new Date()
  if (Number.isNaN(date.getTime())) return beijingTime(null)
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

/**
 * Month totals, legend, source mix and model mix; missing prices stay visible and are not folded into 「其他」.
 * @param {Record<string, object>|undefined} days @returns {object}
 */
export function summarizeMonth(days) {
  const sourceMap = new Map()
  const modelMap = new Map()
  const usedSources = new Set()
  let total = 0
  let cost = 0
  let hasCost = false
  let maxRows = 1

  for (const [date, day] of Object.entries(days || {})) {
    if (!day) continue
    const ready = day.status !== 'failed'
    const dayTotal = Number(day.total) || 0
    if (ready) total += dayTotal
    const failedCount = Array.isArray(day.failedSources) ? day.failedSources.length : 0
    const rowCount = daySourceRows(day).length + failedCount
    if (rowCount > maxRows) maxRows = rowCount

    if (!ready) continue

    for (const [id, value] of Object.entries(day.sources || {})) {
      const tokens = sourceTotal(value)
      if (!(tokens > 0)) continue
      usedSources.add(id)
      let row = sourceMap.get(id)
      if (!row) {
        row = {
          id,
          name: sourceName(id),
          color: sourceColor(id),
          total: 0,
          cost: 0,
          hasCost: false,
          missing: false,
        }
        sourceMap.set(id, row)
      }
      row.total += tokens
      const models = sourceModels(value)
      const entries = modelEntries(models)
      if (entries.length) {
        const result = calculateCosts(entries, date)
        for (const entry of entries) {
          if ((Number(models[entry.name]?.total) || 0) > 0 && result.modelCosts.get(entry.name) === null) {
            row.missing = true
          }
        }
        if (result.totalCost !== null) {
          row.cost += result.totalCost
          row.hasCost = true
        }
      }
    }

    const dayResult = calculateCosts(modelEntries(day.models), date)
    if (dayResult.totalCost !== null) {
      cost += dayResult.totalCost
      hasCost = true
    }

    for (const [key, model] of Object.entries(day.models || {})) {
      const tokens = Number(model?.total) || 0
      if (!(tokens > 0)) continue
      const name = modelDisplayName(key)
      let row = modelMap.get(name)
      if (!row) {
        row = { name, total: 0, cost: 0, hasCost: false, missing: false }
        modelMap.set(name, row)
      }
      row.total += tokens
      const modelCost = calculateCosts([{ name: key, ...(model || {}) }], date).modelCosts.get(key)
      if (modelCost === null) row.missing = true
      else if (typeof modelCost === 'number') {
        row.cost += modelCost
        row.hasCost = true
      }
    }
  }

  const sourceRows = [...sourceMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  const modelRows = [...modelMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  return { total, cost, hasCost, maxRows, usedSources, sourceRows, modelRows }
}

/** @param {Set<string>} usedSources @returns {Array<string>} */
export function legendSources(usedSources) {
  const extras = [...usedSources].filter((id) => !SOURCE_ORDER.includes(id)).sort()
  return [...SOURCE_ORDER.filter((id) => usedSources.has(id)), ...extras]
}

/** @param {object} summary @returns {Array<object>} */
export function toolMixRows(summary) {
  return summary.sourceRows.map((row) => ({
    key: row.id,
    name: row.name,
    total: row.total,
    missing: row.missing,
    styleColor: row.color,
    costText: row.hasCost
      ? `约 ${formatUsd(row.cost)}${row.missing ? ' · 缺价' : ''}`
      : '—',
  }))
}

/** @param {object} summary @returns {Array<object>} */
export function modelMixRows(summary) {
  const sorted = summary.modelRows
  const top = sorted.filter((row, index) => index < 6 || row.missing)
  const rest = sorted.filter((row, index) => !(index < 6 || row.missing))
  const rows = top.map((row, index) => ({
    key: row.name,
    name: row.name,
    total: row.total,
    missing: row.missing,
    styleColor: MODEL_COLORS[index] || 'var(--fg-3)',
    costText: row.missing ? '没价格' : row.hasCost ? `约 ${formatUsd(row.cost)}` : '—',
  }))
  if (rest.length) {
    const tokens = rest.reduce((sum, row) => sum + row.total, 0)
    const restCost = rest.reduce((sum, row) => sum + (row.hasCost ? row.cost : 0), 0)
    rows.push({
      key: '__other__',
      name: `其他 ${rest.length} 个`,
      total: tokens,
      other: true,
      missing: false,
      styleColor: 'var(--fg-4)',
      costText: `约 ${formatUsd(restCost)}`,
    })
  }
  return rows
}