/**
 * 一天里要算的几家：扫出来，和已经存下的对上
 *
 * 没扫成分三种，不能混：
 * - 应用正在退出：这天整个不算数；
 * - 扫描子进程自己没了：换个新的再扫一次，还是没了就先放下，这天不存、下次再算；
 * - 记录真的读不出：记下原因，留着上次读成功的。
 *
 * @module services/usageDayScan
 */
const { toStored, keepStored, withoutIds } = require('./usageStoredRecords')

// 失败原因只放行稳定错误码，异常文字一律 UNKNOWN（第 1 轮 1-8）
const STABLE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/
const stableCode = (value) => (typeof value === 'string' && STABLE_CODE.test(value) ? value : 'UNKNOWN')
const failureReason = (error) => {
  if (typeof error?.code === 'string' && STABLE_CODE.test(error.code)) return error.code
  if (typeof error?.message === 'string' && STABLE_CODE.test(error.message)) return error.message
  return 'UNKNOWN'
}

/**
 * @param {object} deps
 * @param {(id: string) => Promise<string>} deps.status - 这家的记录目录在不在：present / missing
 * @param {(id: string, start: Date, end: Date, options: object) => Promise<Array<object>>} deps.scan - 扫一家的一段时间
 * @param {() => boolean} deps.isIsolated - 各家是不是在各自的子进程里扫
 * @param {() => void} deps.onScan - 真的去扫了一家
 * @returns {(day: object) => Promise<{sources: Record<string, object>, aborted: boolean, interrupted: boolean}>}
 *   sources：扫过的几家要存的样子；aborted：应用正在退出；interrupted：有一家是子进程没了、没扫成
 */
function createDayScan({ status, scan, isIsolated, onScan }) {
  /**
   * @param {object} day
   * @param {string[]} day.ids - 要扫哪几家
   * @param {object|null} day.old - 这天已经存下的
   * @param {Date} day.start - 开始（含）
   * @param {Date} day.end - 结束（不含）；过去的日子是 24:00
   * @param {boolean} day.isOver - 这天过完了
   * @param {Date} day.now - 现在
   * @param {object} day.window - 这一趟的扫描窗口
   */
  return async function scanDay({ ids, old, start, end, isOver, now, window }) {
    const sources = {}
    let aborted = false,
      interrupted = false
    const options = {
      windowContext: window.context,
      strictScan: true,
      windowKey: window.windowKey,
      windowStart: window.windowStart,
    }
    const lastReadyOf = (id) => (old?.sources[id]?.status === 'ready' ? old.sources[id] : old?.sources[id]?.lastSuccess)

    /** 一趟里每家只多试一次：一扫就没的，不能每天都试两遍 */
    async function scanTwice(id, from, to, scanOptions) {
      try {
        return await scan(id, from, to, scanOptions)
      } catch (error) {
        if (error?.interrupted !== true || error.disposed === true || window.retried.has(id)) throw error
        window.retried.add(id)
        return scan(id, from, to, scanOptions)
      }
    }

    function notScanned(id, error) {
      // 应用退出时子进程被 dispose 打断：不把正常来源写成 failed 落盘，保留旧缓存下次启动重扫
      if (error?.disposed === true) {
        aborted = true
        return
      }
      if (error?.interrupted === true) interrupted = true
      // 记下稳定的失败错误码（不存异常文字/路径），排查时能区分权限、格式、超时等
      const previous = lastReadyOf(id)
      sources[id] = {
        status: 'failed',
        reason: failureReason(error),
        records: [],
        cutoff: end.toISOString(),
        complete: false,
        ...(previous ? { lastSuccess: previous } : {}),
      }
    }

    async function scanSource(id) {
      try {
        const exists = await status(id)
        if (exists !== 'missing') onScan()
        let unfinished = false
        const onUnfinished = () => {
          unfinished = true
        }
        const raw = exists === 'missing' ? [] : await scanTwice(id, start, end, { ...options, onUnfinished })
        if (!Array.isArray(raw)) throw Error('INVALID_SCAN_RESULT')
        sources[id] = {
          status: exists === 'missing' ? 'missing' : 'ready',
          records: toStored(raw, start.getTime(), end.getTime()),
          cutoff: end.toISOString(),
          complete: isOver && !unfinished,
          ...(isOver && unfinished ? { unfinished } : {}),
        }
      } catch (error) {
        notScanned(id, error)
      }
    }

    /** 日志里已经没了的，用存下的补回来 */
    async function keepLost(id, scanned) {
      const source = sources[id]
      try {
        const { records, kept } = await keepStored(lastReadyOf(id)?.records || [], source.records, async () => ({
          // 改由另一家读到了（工具换了目录）
          others: scanned.filter((other) => other.id !== id).flatMap((other) => other.records),
          // 挪到了零点以后（先写中间数、后写最终数）
          later: now > end && source.status !== 'missing' ? toStored(await scanTwice(id, end, now, options), end.getTime(), now.getTime()) : [],
        }))
        if (kept) Object.assign(source, { status: 'ready', records, kept })
        else source.records = records
      } catch (error) {
        // 没查成不等于没挪走：和没扫成一样处理
        notScanned(id, error)
      }
    }

    if (isIsolated()) {
      // 各来源在不同的子进程里：一起扫，这天只等最慢的那个
      await Promise.all(ids.map(scanSource))
    } else {
      // 同进程里一起扫不会更快，还要同时占几份内存
      for (const id of ids) {
        await scanSource(id)
        if (aborted) break
      }
    }
    if (aborted) return { sources, aborted, interrupted }

    // 都扫完才对：要知道是不是改由另一家读到了
    const readyIds = ids.filter((id) => sources[id].status !== 'failed')
    const scanned = readyIds.map((id) => ({ id, records: sources[id].records }))
    for (const id of readyIds) await keepLost(id, scanned)
    if (aborted) return { sources, aborted, interrupted }
    for (const id of readyIds) if (sources[id].complete) sources[id].records = withoutIds(sources[id].records)
    return { sources, aborted, interrupted }
  }
}

module.exports = { createDayScan, failureReason, stableCode }
