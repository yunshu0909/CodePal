/**
 * 订阅管理页的显示契约（3.0.1 D4，P-01～P-10）。
 * - 倍数一位小数，≥100 取整；金额一律美元显示，人民币套餐按这期汇率折美元。
 * - 一张卡多个状态只显示一个标签：读不出 ＞ 没填订阅费 ＞ 缺价 ＞ 快到期。
 * - 折合价是算出来的，只写「按官方价约值」，不写花了 / 省了。
 * - 倍数旁边一直写着这期从哪天到哪天；没回本时写清是第几天，刚开始和不划算不会看混。
 * @module pages/plan/planPresentation
 */
import { worthText } from '../usage/calendarUtils'
import { providerLabel, sourceLabel } from './channels'

const DAYS = 86400000
/** @param {string} a @param {string} b @returns {number} b - a（天） */
export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAYS)
}
/** @param {number|null} value 折合 / 订阅费 @returns {string} 一位小数，≥100 取整，算不出横杠 */
export function formatMultiplier(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value >= 100) return Math.round(value).toLocaleString('en-US') + '×'
  return value.toFixed(1) + '×'
}
/** @param {number|null} value USD @returns {string} 取整美元或横杠（保留旧导出） */
export function formatUSD(value) {
  return typeof value !== 'number' || !Number.isFinite(value) ? '—' : '$' + Math.round(value).toLocaleString('en-US')
}
/**
 * 订阅卡 / 未归列表里的美元金额：≥100 取整千分位，≥1 取整，<1 保留两位。
 * @param {number|null} value USD @returns {string}
 */
export function formatUsdAmount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value >= 100) return '$' + Math.round(value).toLocaleString('en-US')
  if (value >= 1) return '$' + Math.round(value)
  if (value > 0) return '$' + value.toFixed(2)
  return '$0'
}
/** @param {number|null} value 金额（默认美元，可带两位小数） @param {'USD'|'CNY'} [currency] @returns {string} 订阅费显示 */
export function formatFee(value, currency = 'USD') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const symbol = currencySymbol(currency)
  if (Number.isInteger(value)) return symbol + value.toLocaleString('en-US')
  return symbol + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
/** @param {'USD'|'CNY'} [currency] @returns {string} 币种符号 */
export function currencySymbol(currency) {
  return currency === 'CNY' ? '¥' : '$'
}
/**
 * 弹层里的汇率提示：汇率最多保留 4 位小数并去掉末尾 0；取不到时写兜底文案。
 * @param {number|null} rate 当前价格表的 exchangeRate @returns {string}
 */
export function exchangeRateHint(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return '算比例时按价格表里的汇率折算'
  return `算比例时按 1 美元 = ${Number(rate.toFixed(4))} 元折算`
}
/** @param {number|null} value 金额（已是该币种） @param {'USD'|'CNY'} [currency] @returns {string} 取整金额或横杠 */
export function formatMoney(value, currency = 'USD') {
  return typeof value !== 'number' || !Number.isFinite(value) ? '—' : currencySymbol(currency) + Math.round(value).toLocaleString('en-US')
}
/**
 * 这期订阅费按这期汇率折成美元（界面统一美元显示）。
 * @param {object|null} cycle @param {'USD'|'CNY'} [currency] @returns {number|null}
 */
export function feeInUSD(cycle, currency = 'USD') {
  const price = cycle?.price
  if (typeof price !== 'number' || !Number.isFinite(price)) return null
  if (currency !== 'CNY') return price
  const rate = cycle?.exchangeRate
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? price / rate : null
}
/** @param {object|null} usage @param {'USD'|'CNY'} currency @returns {object|null} 旧导出保留 */
export function usageInCurrency(usage, currency) {
  if (!usage || currency !== 'CNY') return usage
  const rate = usage.exchangeRate
  const conv = (v) => (typeof v === 'number' && Number.isFinite(v) && rate ? v * rate : typeof v === 'number' && !rate ? null : v)
  return { ...usage, total: conv(usage.total), models: (usage.models || []).map((m) => ({ ...m, cost: conv(m.cost) })) }
}
/** @param {string} date YYYY-MM-DD @returns {string} MM.DD */
export function monthDay(date) {
  return date?.slice(5).replace('-', '.') || ''
}
/** @param {string} start @param {string} end @returns {string} MM.DD–MM.DD */
export function formatRange(start, end) {
  return `${monthDay(start)}–${monthDay(end)}`
}
/** @param {string} start 扣费那天 @param {string} today @returns {string} 头 7 天写「才第 N 天」，以后写「第 N 天」；扣费那天是第 1 天 */
export function dayOfCycleText(start, today) {
  const nth = Math.max(1, daysBetween(start, today) + 1)
  return `${nth <= 7 ? '才' : ''}第 ${nth} 天`
}
/** @param {number} day @returns {string} 1 月 / 12 月 */
export function monthNumber(day) {
  return `${Number(String(day).slice(5, 7))}月`
}
/** @param {object} cycle @param {boolean} isCurrent @returns {string} 柱下月份 */
export function cycleMonthLabel(cycle, isCurrent) {
  if (isCurrent) return '本期'
  return `${monthNumber(cycle.start)}${cycle.estimated ? '·估' : ''}`
}
/** @param {object} failed @returns {string} 读失败原因（接口 A 约定） */
export function failedReasonText(failed) {
  const code = failed?.code
  const path = failed?.path || ''
  if (code === 'EACCES' || code === 'EPERM') return `没有权限读 ${path}`.trim()
  return `读取出错（${code || 'UNKNOWN'}）`
}
/** @param {Array<object>} failedSources @returns {string} 这期读不出的来源说明 */
export function failedLineText(failedSources) {
  return (failedSources || []).map((f) => `${sourceLabel(f.id)} 的记录读不出：${failedReasonText(f)}`).join('；')
}
/** @param {object} row 未算进订阅的用量行（接口 D） @returns {string} 为什么没算进去 */
export function reasonText(row) {
  switch (row?.reason) {
    case 'no-plan': return '本机没有对应的订阅'
    case 'explicit-only': return '记录里分不清是订阅还是按量（CodePal 后台调用）'
    case 'needs-provider': return `记录里分不清走 ${sourceLabel(row.source)} 官方还是千帆（旧记录没写供应商）`
    case 'tie': return '两份订阅都对得上，分不清算哪份'
    case 'payg': return '你选了按量付费'
    default: return ''
  }
}
/** @param {object} row @returns {boolean} 分不清的三种原因用橙字 */
export function isAmbiguousReason(row) {
  return ['explicit-only', 'needs-provider', 'tie'].includes(row?.reason)
}
/**
 * 历史接口不可用（旧主进程 / 测试只给了 queryPlan）时，用账本周期的价格和本期用量拼出可显示的列表。
 * 往期的折合拿不到，不编数。
 * @param {object} plan @param {object|null} usage @param {'USD'|'CNY'} currency @returns {Array<object>}
 */
export function fallbackCycles(plan, usage, currency = 'USD') {
  const list = Array.isArray(plan?.cycles) ? plan.cycles : []
  if (!list.length) return []
  const lastIndex = list.length - 1
  return list.map((cycle, index) => {
    if (index !== lastIndex) {
      return {
        ...cycle, current: false, estimated: cycle.estimated === true,
        valueUSD: null, multiplier: null, breakevenDay: null, missingModels: [], failedSources: [], exchangeRate: null
      }
    }
    const missingModels = (usage?.models || []).filter((m) => m.cost === null).map((m) => m.name)
    const valueUSD = typeof usage?.total === 'number' && Number.isFinite(usage.total) ? usage.total : null
    const rate = typeof usage?.exchangeRate === 'number' && usage.exchangeRate > 0 ? usage.exchangeRate : null
    const fee = feeInUSD({ ...cycle, exchangeRate: rate }, currency)
    return {
      ...cycle, current: true, estimated: cycle.estimated === true,
      valueUSD,
      multiplier: valueUSD === null || !fee ? null : valueUSD / fee,
      breakevenDay: null,
      missingModels,
      failedSources: [],
      exchangeRate: rate,
      ...(usage?.recordsFrom ? { recordsFrom: usage.recordsFrom } : {})
    }
  })
}
/** @param {Array<object>} cycles @returns {Array<object>} 补默认字段，按接口 C */
export function normalizeCycles(cycles, currency = 'USD') {
  const list = Array.isArray(cycles) ? cycles : []
  return list.map((cycle, index) => {
    const current = index === list.length - 1
    const missingModels = Array.isArray(cycle.missingModels) ? cycle.missingModels : []
    const failedSources = Array.isArray(cycle.failedSources) ? cycle.failedSources : []
    const pending = cycle.pending === true
    const valueUSD = typeof cycle.valueUSD === 'number' && Number.isFinite(cycle.valueUSD) ? cycle.valueUSD : null
    const rate = typeof cycle.exchangeRate === 'number' && Number.isFinite(cycle.exchangeRate) ? cycle.exchangeRate : null
    const fee = feeInUSD({ ...cycle, exchangeRate: rate }, currency)
    const rawMultiplier = typeof cycle.multiplier === 'number' && Number.isFinite(cycle.multiplier)
      ? cycle.multiplier
      : valueUSD === null || !fee ? null : valueUSD / fee
    // 人民币没有汇率时不能把人民币当美元算：倍数和回本一律算不出；统计中的期先不给倍数
    const multiplier = pending || fee === null ? null : rawMultiplier
    const breakevenDay = pending || fee === null || multiplier === null
      ? null
      : typeof cycle.breakevenDay === 'number' && Number.isFinite(cycle.breakevenDay) ? cycle.breakevenDay : null
    return {
      ...cycle,
      current,
      pending,
      estimated: cycle.estimated === true,
      valueUSD,
      multiplier,
      breakevenDay,
      missingModels,
      failedSources,
      unverifiable: cycle.unverifiable === true,
      exchangeRate: rate
    }
  })
}
/** @param {object} plan @returns {boolean} 这张卡是否已经填了有效的订阅费和扣费日 */
export function hasFeePlan(plan) {
  const planCycles = Array.isArray(plan?.cycles) ? plan.cycles : []
  return Boolean(
    planCycles.length
    && typeof plan.price === 'number' && Number.isFinite(plan.price) && plan.price > 0
    && Number.isInteger(plan.billingDay) && plan.billingDay >= 1 && plan.billingDay <= 31
  )
}
/**
 * 没填订阅费时算本期起点：有扣费日就从这个扣费日算，没有就按本月整月。
 * @param {object} plan @param {object} metadata @param {string} today YYYY-MM-DD
 * @returns {{start: string, withDay: boolean}}
 */
export function noFeePeriod(plan, metadata, today) {
  const day = Number.isInteger(plan?.billingDay) ? plan.billingDay : metadata?.suggestedBillingDay
  const [y, m, d] = today.split('-').map(Number)
  if (Number.isInteger(day) && day >= 1 && day <= 31) {
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const thisBoundary = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, dim)).padStart(2, '0')}`
    if (thisBoundary <= today) return { start: thisBoundary, withDay: true }
    const prev = new Date(Date.UTC(y, m - 2, 1))
    const py = prev.getUTCFullYear(), pm = prev.getUTCMonth() + 1
    const pdim = new Date(Date.UTC(py, pm, 0)).getUTCDate()
    return { start: `${py}-${String(pm).padStart(2, '0')}-${String(Math.min(day, pdim)).padStart(2, '0')}`, withDay: true }
  }
  return { start: `${y}-${String(m).padStart(2, '0')}-01`, withDay: false }
}
/** @param {number} tokens @returns {string} 0 写 0；剩下的走 formatToken（在组件里传入） */
export function describeNoFeeHint({ plan, metadata, today, tokens, cost, formatToken }) {
  const period = noFeePeriod(plan, metadata, today)
  const tok = formatToken(tokens || 0)
  const amount = formatUsdAmount(cost)
  if (period.withDay) return `填了以后显示这一期值回几倍。本期 ${monthDay(period.start)} 起已用 ${tok}，${worthText(amount)}`
  return `填了以后显示这一期值回几倍。本月 ${monthDay(period.start)} 起已用 ${tok}，${worthText(amount)}；填了扣费日再按本期算`
}
/**
 * 往期还没算完时写明在算哪期、还剩几期。后台从近到远补，正在算的就是没算好的里最近的那期。
 * 还没找到最早用到哪天、一期往期都列不出来时，先说还在统计。
 * @param {Array<object>} list 归一后的周期，最后一个是本期 @param {boolean} [searching] 还在找最早那天 @returns {string} 都算完了为 ''
 */
export function pastPendingText(list, searching = false) {
  const waiting = list.slice(0, -1).filter((cycle) => cycle.pending)
  if (!waiting.length) return searching && list.length === 1 ? '往期还在统计' : ''
  const computing = waiting.at(-1)
  return `往期还在统计：正在算 ${formatRange(computing.start, computing.end)}，还剩 ${waiting.length} 期`
}
/**
 * 卡片视图：状态、标签、选中那期的数字和副行。
 * @param {object} input plan / normalized cycles / searching / selectedIndex / today / metadata / currency / monthUsage
 * @returns {object}
 */
export function buildPlanView({ plan, cycles, searching = false, selectedIndex = -1, today, metadata, currency = 'USD', monthUsage = null, monthFailed = false, formatToken = (n) => String(n) }) {
  const hasFee = hasFeePlan(plan)
  const list = normalizeCycles(cycles, currency)
  const currentIndex = list.length ? list.length - 1 : -1
  const safeSelected = Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < list.length ? selectedIndex : currentIndex
  const selected = safeSelected >= 0 ? list[safeSelected] : null
  const current = currentIndex >= 0 ? list[currentIndex] : null
  const isCurrent = safeSelected === currentIndex
  const paused = Boolean(plan?.stopped) && hasFee
  const expired = Boolean(hasFee && !paused && current && today >= current.end)
  const daysLeft = current ? daysBetween(today, current.end) : null

  const currentFail = Boolean(current && (current.failedSources.length > 0 || current.unverifiable))
  const currentMissing = Boolean(current && current.missingModels.length > 0)
  let tag = null
  if (currentFail) tag = { text: '读不出', tone: 'red' }
  else if (!hasFee && monthFailed) tag = { text: '读不出', tone: 'red' }
  else if (!hasFee) tag = { text: '没填订阅费', tone: 'gray' }
  else if (currentMissing) tag = { text: '缺价', tone: 'orange' }
  else if (expired) tag = { text: '已到期 · 待确认', tone: 'red' }
  else if (paused) tag = { text: '已停', tone: 'gray' }
  else if (daysLeft !== null) tag = { text: `还剩 ${Math.max(0, daysLeft)} 天`, tone: daysLeft <= 3 ? 'orange' : 'gray' }

  const buttonLabel = hasFee ? '改价格' : '填订阅费'
  const state = !hasFee ? 'unset' : paused ? 'paused' : expired ? 'expired' : 'active'

  const selectedFail = Boolean(selected && (selected.failedSources.length > 0 || selected.unverifiable))
  const selectedPending = Boolean(selected && !selectedFail && selected.pending)
  const fullMissing = Boolean(selected && !selectedFail && !selectedPending && selected.missingModels.length > 0 && selected.valueUSD === null)
  const partialMissing = Boolean(selected && !selectedFail && !selectedPending && !fullMissing && selected.missingModels.length > 0)
  const fee = selected ? feeInUSD(selected, currency) : null
  const shortfall = selected && fee !== null && selected.valueUSD !== null ? fee - selected.valueUSD : null
  const feeDisplay = selected
    ? (fee !== null ? formatFee(fee) : (typeof selected.price === 'number' ? formatFee(selected.price, currency) : '—'))
    : '—'

  const result = {
    hasFee, state, paused, expired, daysLeft, tag, buttonLabel, list, currentIndex, selectedIndex: safeSelected,
    selected, current, isCurrent, selectedFail, fullMissing, partialMissing, fee,
    pending: selectedPending,
    pastPending: pastPendingText(list, searching),
    rangeText: selected ? formatRange(selected.start, selected.end) : '',
    multiplierText: selectedPending ? '' : selected ? formatMultiplier(selected.multiplier) : '—',
    heroPrefix: partialMissing ? '至少 ' : '',
    breaker: null,
    feeText: selected && !selectedPending ? `${worthText(formatUsdAmount(selected.valueUSD))} / 订阅费 ${feeDisplay}${selected.estimated ? '（估）' : ''}` : '',
    missingText: selected && selected.missingModels.length ? `${selected.missingModels.join('、')} 没有 API 价` : '',
    failLines: selectedFail
      ? (selected.failedSources.length
          ? selected.failedSources.map((f) => `${sourceLabel(f.id)} 的记录读不出：${failedReasonText(f)}`)
          : ['这期的记录分不出工具，算不出比例'])
      : [],
    noFeeHint: ''
  }
  if (!hasFee) {
    result.noFeeHint = describeNoFeeHint({ plan, metadata, today, tokens: monthUsage?.tokens || 0, cost: monthUsage?.cost ?? null, formatToken })
  }
  if (selected && !selectedFail && !fullMissing && !selectedPending) {
    if (selected.breakevenDay !== null) {
      result.breaker = { tone: 'green', text: `扣费后第 ${selected.breakevenDay} 天回本` }
    } else if (shortfall !== null && shortfall > 0) {
      result.breaker = { tone: 'orange', text: isCurrent ? `${dayOfCycleText(selected.start, today)}，还差 ${formatUsdAmount(shortfall)} 回本` : '那期没回本' }
    }
  }
  return result
}
/** @param {Array<object>} models Sorted precise costs. @param {number|null} total Known subtotal. @returns {Array<object>} 旧导出保留 */
export function visibleModels(models, total) {
  const ordered = [...(models || [])].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || a.name.localeCompare(b.name))
  let rows = ordered.slice(0, 6)
  if (ordered.length > 6) {
    const priced = ordered.filter((x) => x.cost !== null)
    const missing = ordered.filter((x) => x.cost === null).slice(0, priced.length ? 5 : 6)
    const shown = [...priced.slice(0, 6 - missing.length), ...missing]
    rows = shown
    const rest = ordered.filter((x) => !shown.includes(x)),
      known = rest.filter((x) => x.cost !== null)
    rows.push({
      name: `其他 ${rest.length} 个`,
      cost: known.length ? known.reduce((s, x) => s + x.cost, 0) : null,
      other: true
    })
  }
  return rows.map((row, index) => ({
    ...row,
    index,
    fraction: row.cost !== null && total > 0 ? Math.min(1, Math.max(0, row.cost / total)) : 0
  }))
}
/** @param {object} input 旧签名保留（测试或外部引用），返回旧描述 */
export function describePlan({ plan, cycle, usage, today, loading = false, error = null, currency = 'USD' }) {
  if (!cycle || !plan.cycles?.length) {
    return { state: 'unset', multiplier: '—', subtitle: '填订阅费后计算', total: null, models: [], badge: '', progress: 0 }
  }
  const history = cycle.id ? cycle.id !== plan.cycles.at(-1).id : cycle.start !== plan.cycles.at(-1).start
  const state = history ? 'history' : plan.stopped ? 'paused' : today >= cycle.end ? 'expired' : 'active'
  const total = error ? null : usage?.total ?? null
  const ratio = total === null ? null : total / cycle.price
  const recordsFrom = error ? null : usage?.recordsFrom || null
  const missingCount = error ? 0 : usage?.missingCount || 0
  const bad = ratio !== null && ratio < 1 && total > 0 && !recordsFrom && !missingCount
  const n = daysBetween(today, cycle.end), duration = daysBetween(cycle.start, cycle.end)
  const warning = state === 'active' && n >= 1 && n <= 3
  const badge = state === 'history' ? '已结束' : state === 'paused' ? '已停' : state === 'expired' ? '已到期 · 待确认' : warning ? '快到期' : ''
  let subtitle = recordsFrom ? `记录从 ${monthDay(recordsFrom)} 起` : missingCount ? `${missingCount} 个模型缺价格，未计入` : total > 0 ? bad ? `还差 ${formatMoney(cycle.price - total, currency)} 回本` : ratio >= 1 ? `省了 ${formatMoney(total - cycle.price, currency)}` : '' : ''
  if (loading) subtitle = '正在统计…'
  if (state === 'paused') subtitle = '已停 · 最后一期结果'; else if (state === 'expired') subtitle = '这期续了吗？'
  const remaining = state === 'history' ? `已结束 · ${duration} 天` : state === 'paused' ? '已停' : state === 'expired' ? `${monthDay(cycle.end)} 已到期` : n === 1 ? '今天到期' : `还剩 ${n} 天`
  return {
    state, badge, warning, bad, estimated: cycle.estimated === true,
    multiplier: formatMultiplier(ratio), subtitle, total,
    models: error ? [] : usage?.models || [], remaining,
    progress: state === 'active' ? Math.min(1, Math.max(0, daysBetween(cycle.start, today) / duration)) : 1
  }
}
/** @param {object} row @returns {string} 未归行标签 */
export function channelLabel(row) {
  return `${sourceLabel(row?.source)} · ${providerLabel(row?.provider)}`
}