/**
 * 用量统计用的北京日期
 * - 一天是北京时间的 0 点到 24 点；日期都写成 YYYY-MM-DD，可以直接比大小。
 * @module services/usageDates
 */
const DAY = 86400000
const dayKey = (date) => new Date(new Date(date).getTime() + 8 * 3600000).toISOString().slice(0, 10)
const midnight = (key) => new Date(key + 'T00:00:00+08:00')
const validDay = (key) =>
  typeof key === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(key) &&
  Number.isFinite(midnight(key).getTime()) &&
  dayKey(midnight(key)) === key
const nextDay = (key) => dayKey(new Date(midnight(key).getTime() + DAY))
const shiftMonth = (month, delta) => {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}
const previousDay = (key) => dayKey(new Date(midnight(key).getTime() - DAY))
/** @param {string} month YYYY-MM @returns {string} 下个月 1 号 */
const monthEnd = (month) => shiftMonth(month, 1) + '-01'

module.exports = { DAY, dayKey, midnight, validDay, nextDay, previousDay, shiftMonth, monthEnd }
