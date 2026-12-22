/**
 * 扫描子进程里的窗口
 *
 * 一次补数会连着要很多天，这些天共用一个窗口（目录只列一次）；
 * 读过的文件跨窗口也记着（按修改时间和大小认），换一次查询不用重读。
 *
 * @module electron/services/usageScanWindows
 */
const { createLogScanWindowContext } = require('../logScanner')
const { createFileRecordsRegistry } = require('../usageFileRecords')

/** 同时保留的窗口上限，防止主进程漏发释放时越攒越多 */
const MAX_WINDOW_CONTEXTS = 16

/** 查询都结束后，明细只留最近两天的：每 5 分钟刷新今天要用，再早的要用时重读 */
const KEEP_ROWS_MS = 2 * 86400000

/**
 * @param {{createWindowContextFn?: Function}} [deps] - 窗口工厂（测试用）
 * @returns {{contextFor: (request: object) => object|null, release: (windowKey: string) => void}}
 */
function createScanWindows({ createWindowContextFn = createLogScanWindowContext } = {}) {
  const windows = new Map()
  const fileRecords = createFileRecordsRegistry()

  return {
    /**
     * @param {{windowKey?: string, windowStart?: string, start: string}} request - 扫描请求
     * @returns {object|null} 这次查询的窗口；请求没带窗口时为 null
     */
    contextFor(request) {
      if (!request.windowKey) return null
      let context = windows.get(request.windowKey)
      if (!context) {
        const asked = request.windowStart ? new Date(request.windowStart) : new Date(request.start)
        const windowStart = Number.isNaN(asked.getTime()) ? new Date(request.start) : asked
        context = createWindowContextFn(windowStart, { fileRecords })
      }
      // 重新放到最后：先被挤掉的总是最久没用的
      windows.delete(request.windowKey)
      windows.set(request.windowKey, context)
      if (windows.size > MAX_WINDOW_CONTEXTS) windows.delete(windows.keys().next().value)
      return context
    },

    /** @param {string} windowKey - 用完的窗口 */
    release(windowKey) {
      windows.delete(windowKey)
      if (!windows.size) fileRecords.dropRowsBefore(Date.now() - KEEP_ROWS_MS)
    },
  }
}

module.exports = { MAX_WINDOW_CONTEXTS, createScanWindows }
