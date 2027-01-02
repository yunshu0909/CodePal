/**
 * 每份会话文件只读一遍，之后按时间段取
 *
 * 统计是一天一天算的，同一份会话文件会被很多天选中。以前换一天（或换一次查询）就重读一遍，
 * 十几 GB 记录第一次打开要等一两分钟。这里按「路径 + 修改时间 + 大小」记住一份文件里的全部用量，
 * 以及最早、最晚一条的时间：和要算的那段时间不沾边的文件连明细都不用翻。
 *
 * 只记读成功的；读失败照常抛给调用方，下次再要时重新读。
 *
 * @module electron/usageFileRecords
 */
const { writtenUntil } = require('./usageFileWriting')

/** 一个来源最多记多少条明细；超了从最早读进来的开始丢，时间范围照留 */
const MAX_ROWS = 400000

/**
 * @param {{maxRows?: number}} [options] - 上限（测试用）
 * @returns {{between: Function, dropRowsBefore: Function}} 一个来源的文件记录
 */
function createFileRecords({ maxRows = MAX_ROWS } = {}) {
  const files = new Map()
  let kept = 0

  function dropRows(entry) {
    if (!entry.rows) return
    kept -= entry.rows.length
    entry.rows = null
  }

  function keepRows(path, entry, rows) {
    entry.known = true
    entry.first = Infinity
    entry.last = -Infinity
    for (const row of rows) {
      if (row.at < entry.first) entry.first = row.at
      if (row.at > entry.last) entry.last = row.at
    }
    // 读的时候文件又变了、换成了新的一条：旧的这份只给这次用，不记明细
    if (files.get(path) !== entry) return
    dropRows(entry)
    entry.rows = rows
    kept += rows.length
    // 挪到最后：先丢的总是最早读进来的
    files.delete(path)
    files.set(path, entry)
    for (const other of files.values()) {
      if (kept <= maxRows) break
      if (other !== entry) dropRows(other)
    }
  }

  /** 还在写、又还没写到 endMs：这段时间的用量可能没到齐。写完了的记住，不再查 */
  function mayGrowBefore(file, entry, endMs, endOf) {
    if (entry.isWritten || entry.last >= endMs) return false
    const until = writtenUntil(file, endOf)
    entry.isWritten = until === null
    return typeof until === 'number' && until < endMs
  }

  return {
    /**
     * 这份文件里落在 [startMs, endMs) 的用量
     * @param {{path: string, mtime: Date, mtimeMs?: number, size?: number}} file - 文件和它的修改时间、大小
     * @param {number} startMs - 开始（含）
     * @param {number} endMs - 结束（不含）
     * @param {() => Promise<Array<{at: number}>>} read - 读出这份文件全部时段的用量，at 是毫秒
     * @param {{onUnfinished?: () => void, endOf?: Function}} [options] - onUnfinished：文件还在写、这段可能没到齐时叫一声；endOf 见 writtenUntil
     * @returns {Promise<Array<{at: number}>>} 保持文件里的先后
     */
    async between(file, startMs, endMs, read, { onUnfinished, endOf } = {}) {
      const stamp = `${file.mtimeMs ?? file.mtime?.getTime()}|${file.size}`
      let entry = files.get(file.path)
      if (!entry || entry.stamp !== stamp) {
        if (entry) dropRows(entry)
        entry = { stamp, rows: null, known: false, first: Infinity, last: -Infinity, isWritten: false, reading: null }
        files.set(file.path, entry)
      }
      const isElsewhere = entry.known && (entry.last < startMs || entry.first >= endMs)
      let rows = isElsewhere ? [] : entry.rows
      if (!rows) {
        // 几处同时要同一份文件：等同一次读取
        entry.reading ||= Promise.resolve()
          .then(read)
          .then((all) => {
            keepRows(file.path, entry, all)
            return all
          })
          .finally(() => {
            entry.reading = null
          })
        rows = await entry.reading
      }
      if (onUnfinished && mayGrowBefore(file, entry, endMs, endOf)) onUnfinished()
      return rows.filter((row) => row.at >= startMs && row.at < endMs)
    },

    /**
     * 丢掉早就结束的文件的明细，时间范围照留（历史补完后不再占内存）
     * @param {number} timeMs - 最晚一条早于这个时刻的都丢
     */
    dropRowsBefore(timeMs) {
      for (const entry of files.values()) if (entry.last < timeMs) dropRows(entry)
    },
  }
}

/**
 * 按来源分开的一组
 * @param {{maxRows?: number}} [options] - 同 createFileRecords
 * @returns {{of: (kind: string) => object, dropRowsBefore: (timeMs: number) => void}}
 */
function createFileRecordsRegistry(options) {
  const kinds = new Map()
  return {
    of(kind) {
      if (!kinds.has(kind)) kinds.set(kind, createFileRecords(options))
      return kinds.get(kind)
    },
    dropRowsBefore(timeMs) {
      for (const records of kinds.values()) records.dropRowsBefore(timeMs)
    },
  }
}

module.exports = { createFileRecordsRegistry }
