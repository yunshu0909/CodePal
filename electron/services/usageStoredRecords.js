/**
 * 存进日文件的一条条用量：长什么样，重扫时怎么和已经存下的对上
 *
 * 存下的用量只增不减。没封账的那天要重扫，重扫时日志可能已经少了：自己清理的、上游程序定期删的、
 * 一份会话太长只读末尾一万行的。按编号对一遍：日志里没了的留着，还在的不重复加。
 *
 * @module services/usageStoredRecords
 */
const FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']
const totalOf = (records) => records.reduce((sum, record) => FIELDS.reduce((all, field) => all + record[field], sum), 0)

/**
 * 扫描结果转成要存的样子，只留 [startMs, endMs) 的
 * @param {Array<object>} raw - 扫描结果
 * @param {number} startMs - 开始（含）
 * @param {number} endMs - 结束（不含）
 * @returns {Array<object>} 带 id：消息编号，没有的用时间
 */
function toStored(raw, startMs, endMs) {
  const records = []
  for (const r of raw) {
    const time = new Date(r.timestamp).getTime()
    if (!(time >= startMs && time < endMs)) continue
    const timestamp = new Date(time).toISOString()
    const record = {
      id: typeof r.messageId === 'string' && r.messageId ? r.messageId : timestamp,
      timestamp,
      model: typeof r.model === 'string' ? r.model : 'unknown',
      project: typeof r.project === 'string' ? r.project : '未知项目',
      // 渠道依据（供应商）一路带进缓存，套餐归属要用（3.0.0 计划第 10 节第 5 条）
      ...(typeof r.provider === 'string' && r.provider.trim() ? { provider: r.provider.trim().slice(0, 64) } : {}),
    }
    for (const field of FIELDS) {
      record[field] = typeof r[field] === 'number' && Number.isFinite(r[field]) ? Math.max(0, Math.floor(r[field])) : 0
    }
    records.push(record)
  }
  return records
}

/** 没有消息编号、拿时间当编号的 */
const isTimeOnly = (record) => record.id === record.timestamp

/**
 * 重扫的结果和已经存下的合起来
 * @param {Array<object>} stored - 上次读成功时存下的
 * @param {Array<object>} scanned - 这次扫到的（toStored 的结果）
 * @param {() => Promise<Set<string>>} [foundElsewhere] - 有存下的在这次结果里找不到时才问：哪些消息编号在别处找到了（不算没了）
 * @returns {Promise<{records: Array<object>, kept: number}>} kept：日志里已经没了、靠存下的留着的条数
 */
async function keepStored(stored, scanned, foundElsewhere) {
  // 老版本存的没有编号，认不出谁是谁：总数真的变少了，才整份留着
  if (stored.some((record) => !record.id)) {
    return totalOf(scanned) < totalOf(stored) ? { records: stored, kept: stored.length } : { records: scanned, kept: 0 }
  }
  const left = new Map()
  for (const record of stored) {
    if (left.has(record.id)) left.get(record.id).push(record)
    else left.set(record.id, [record])
  }
  const before = scanned.map((record) => left.get(record.id)?.shift())
  let lost = [...left.values()].flat()
  if (foundElsewhere && lost.some((record) => !isTimeOnly(record))) {
    const elsewhere = await foundElsewhere()
    lost = lost.filter((record) => isTimeOnly(record) || !elsewhere.has(record.id))
  }
  if (!lost.length) return { records: scanned, kept: 0 }
  // 有消息编号的会越写越全，用新的。只有时间的（Codex 是和前一条相减算出来的）用存下的：
  // 前面的没了再算，这一条会把前面的也算进来
  const records = scanned.map((record, i) => (before[i] && isTimeOnly(record) ? before[i] : record))
  return { records: [...lost, ...records], kept: lost.length }
}

/** 封账以后不再重扫，编号用不上了 */
const withoutIds = (records) => records.map(({ id, ...record }) => record)

module.exports = { toStored, keepStored, withoutIds }
