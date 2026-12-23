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
 * @returns {Array<object>} 带 id：消息编号，没有的用会话编号，再没有用时间
 */
function toStored(raw, startMs, endMs) {
  const records = []
  for (const r of raw) {
    const time = new Date(r.timestamp).getTime()
    if (!(time >= startMs && time < endMs)) continue
    const timestamp = new Date(time).toISOString()
    const record = {
      id: [r.messageId, r.sessionKey].find((id) => typeof id === 'string' && id) || timestamp,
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

/** 认得出是谁的：有消息编号或会话编号，不是拿时间凑的 */
const isNamed = (record) => record.id !== record.timestamp
const timeOf = (record) => Date.parse(record.timestamp)
const contentOf = (record) => [record.timestamp, record.model, ...FIELDS.map((field) => record[field])].join('|')
/** 同一步先写中间数、后写最终数，隔不了这么久 */
const SAME_STEP_MS = 300000

/**
 * 老版本（3.0.2 和更早）存的没有编号：对着现在的日志认出各是谁的。认不出的就是日志里没了的，拿时间当编号
 * @param {Array<object>} stored - 上次存下的
 * @param {Array<object>} scanned - 这次扫到的
 * @param {{others: Array<object>, later: Array<object>}} elsewhere - 别家这天的、自己这天以后的
 * @returns {Array<object>} 都带编号
 */
function withNames(stored, scanned, { others, later }) {
  const same = new Map()
  for (const record of [...scanned, ...others, ...later]) {
    const content = contentOf(record)
    if (same.has(content)) same.get(content).push(record)
    else same.set(content, [record])
  }
  const matched = new Map()
  for (const record of stored) {
    const found = record.id ? record : same.get(contentOf(record))?.shift()
    if (found) matched.set(record, found)
  }
  // 数变大了的：同一步后来写了更全的一版；或者 Codex 前一份文件清掉了，后一份的第一条含着前面的累计
  const taken = new Set(matched.values())
  const sessions = new Set()
  const grown = []
  for (const record of [...scanned, ...later]) {
    const isRunningTotal = record.id.startsWith('codex:')
    if (!taken.has(record) && !sessions.has(record.id)) grown.push({ record, isRunningTotal, room: { ...record } })
    if (isRunningTotal) sessions.add(record.id)
  }
  const findGrown = (record) => {
    const index = grown.findIndex(({ record: next, isRunningTotal, room }) =>
      next.project === record.project &&
      timeOf(next) >= timeOf(record) &&
      (isRunningTotal || (next.model === record.model && timeOf(next) - timeOf(record) <= SAME_STEP_MS)) &&
      FIELDS.every((field) => room[field] >= record[field]))
    if (index < 0) return null
    const { record: next, isRunningTotal, room } = grown[index]
    // 累计数能含着前面好几条；一步只对一条
    if (isRunningTotal) for (const field of FIELDS) room[field] -= record[field]
    else grown.splice(index, 1)
    return next
  }
  return stored.map((record) => ({ ...record, id: (matched.get(record) || findGrown(record))?.id || record.timestamp }))
}

const byId = (records) => {
  const groups = new Map()
  for (const record of records) {
    if (groups.has(record.id)) groups.get(record.id).push(record)
    else groups.set(record.id, [record])
  }
  return groups
}

/**
 * 重扫的结果和已经存下的合起来。同一个编号两边都有：用新的（会越写越全）；
 * 可存下的条数更多、用量也不少，就是日志里少了几条，用存下的（Codex 一个会话一个编号，有很多条）
 * @param {Array<object>} stored - 上次读成功时存下的
 * @param {Array<object>} scanned - 这次扫到的（toStored 的结果）
 * @param {() => Promise<{others: Array<object>, later: Array<object>}>} lookElsewhere - 有存下的在这次结果里找不到时才问：
 *   别家这天读到的、自己这天以后的。在那边找到的不算没了
 * @returns {Promise<{records: Array<object>, kept: number}>} kept：用了几条存下的
 */
async function keepStored(stored, scanned, lookElsewhere) {
  if (!stored.length) return { records: scanned, kept: 0 }
  const fresh = byId(scanned)
  const contents = new Set(scanned.map(contentOf))
  const isHere = (record) => (record.id ? fresh.has(record.id) || !isNamed(record) : contents.has(contentOf(record)))
  const elsewhere = stored.every(isHere) ? { others: [], later: [] } : await lookElsewhere()
  const moved = new Set([...elsewhere.others, ...elsewhere.later].filter(isNamed).map((record) => record.id))
  const lost = []
  const better = new Map()
  for (const [id, before] of byId(withNames(stored, scanned, elsewhere))) {
    const now = fresh.get(id)
    if (!now) {
      if (!moved.has(id)) lost.push(...before)
    } else if (before.length > now.length && totalOf(before) >= totalOf(now)) better.set(id, before)
  }
  const kept = [...lost, ...[...better.values()].flat()]
  return { records: [...kept, ...scanned.filter((record) => !better.has(record.id))], kept: kept.length }
}

/** 封账以后不再重扫，编号用不上了 */
const withoutIds = (records) => records.map(({ id, ...record }) => record)

module.exports = { toStored, keepStored, withoutIds }
