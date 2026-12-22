/**
 * 一天的用量合成几行
 *
 * 归到哪个套餐、折合多少钱，只看「来源、供应商、模型、哪一天」，用不上逐条明细。
 * 一天几千条合成十来行，订阅页每张卡、每一期都要过一遍的就是这十来行，不用每次复制整段明细。
 *
 * @module services/usageDayRows
 */
const FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']

/**
 * @param {{sourceIds: string[], displaySourceId: (id: string) => string}} options - 有哪些来源、对外叫什么
 * @returns {(entry: object, beforeMs: number) => Array<object>} 这一天里早于 beforeMs 的用量，按 来源 + 供应商 + 模型 合并
 */
function createDayRows({ sourceIds, displaySourceId }) {
  // 按那天的数据对象记：重扫会换成新对象，旧的跟着作废
  const merged = new WeakMap()

  function merge(entry, beforeMs) {
    const rows = new Map()
    let last = -Infinity
    for (const id of sourceIds) {
      const source = entry.sources[id]
      if (source?.status !== 'ready') continue
      const shown = displaySourceId(id)
      for (const record of source.records) {
        const time = Date.parse(record.timestamp)
        if (time >= beforeMs) continue
        if (time > last) last = time
        const key = `${shown}\n${record.provider ?? ''}\n${record.model}`
        let row = rows.get(key)
        if (!row) {
          row = {
            timestamp: record.timestamp,
            source: shown,
            model: record.model,
            ...(record.provider ? { provider: record.provider } : {}),
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheCreate: 0,
          }
          rows.set(key, row)
        }
        for (const field of FIELDS) row[field] += record[field]
      }
    }
    return { rows: [...rows.values()], last }
  }

  return (entry, beforeMs) => {
    if (!merged.has(entry)) merged.set(entry, merge(entry, Infinity))
    const all = merged.get(entry)
    // 截止时间比这天最后一条还早（刷新到一半退出过）：这一次按截止时间单独合
    return all.last < beforeMs ? all.rows : merge(entry, beforeMs).rows
  }
}

module.exports = { createDayRows }
