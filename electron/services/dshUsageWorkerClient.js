/**
 * DSH 扫描 worker 客户端
 *
 * 负责：
 * - 懒启动并复用 Electron utilityProcess
 * - 请求/响应配对、超时与崩溃兜底
 * - 普通扫描失败返回空数组；严格扫描失败就报错，应用退出打断的带 `disposed`，调用方凭它不落盘
 *
 * @module electron/services/dshUsageWorkerClient
 */

const path = require('path')
const { pickScanEnv } = require('./usageSourceScan')

/** 默认单次扫描超时：整窗口最坏情况约数十秒，留足余量 */
const DEFAULT_TIMEOUT_MS = 120000

/**
 * 创建一个「隔离进程里跑 DSH 扫描」的执行器
 *
 * @param {object} [options] - 配置
 * @param {string} [options.homeDir] - 用户主目录
 * @param {object} [options.env] - 默认环境变量（只挑扫描路径变量传给子进程）
 * @param {string} [options.platform] - 覆盖平台（测试用）
 * @param {number} [options.timeoutMs] - 单次超时
 * @param {() => object} [options.forkFn] - 启动子进程的工厂（测试注入）
 * @param {object} [options.logger] - 日志器
 * @returns {(start: Date, end: Date) => Promise<Array<object>>} 扫描执行器
 */
function createDshWorkerRunner(options = {}) {
  const homeDir = options.homeDir
  const platform = options.platform
  const defaultEnv = pickScanEnv(options.env || process.env)
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const logger = options.logger || console
  const forkFn = options.forkFn || (() => {
    const { utilityProcess } = require('electron')
    return utilityProcess.fork(path.join(__dirname, 'dshUsageWorker.js'), [], {
      serviceName: 'dsh-usage-scan',
    })
  })

  let child = null
  let disposed = false
  let nextId = 1
  const pending = new Map()

  /** @returns {Error} 没扫成；是应用退出打断的就标明，不能记成「读不出」 */
  const unavailable = () => Object.assign(new Error('DSH_WORKER_UNAVAILABLE'), disposed ? { disposed: true } : {})

  /**
   * 结束所有等待中的请求
   * @param {string} reason - 失败原因
   */
  function failAllPending(reason) {
    // 只有真的丢了进行中的扫描才告警；应用正常退出时 worker 随之退出，没有请求在等
    const dropped = pending.size
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      if (entry.strictScan) entry.reject(unavailable())
      else entry.resolve([])
    }
    pending.clear()

    if (dropped > 0 && reason) {
      logger.warn(`DSH usage worker unavailable (${reason}); DSH data omitted for this window`)
    }
  }

  /**
   * 确保子进程存活
   * @returns {object} 子进程句柄
   */
  function ensureChild() {
    if (child) return child

    child = forkFn()

    child.on('message', (message) => {
      const entry = pending.get(message?.id)
      if (!entry) return

      pending.delete(message.id)
      clearTimeout(entry.timer)

      if (!message.ok) {
        logger.warn(`DSH usage worker returned error: ${message.error}`)
        if (entry.strictScan) entry.reject(new Error('DSH_WORKER_FAILED'))
        else entry.resolve([])
        return
      }

      entry.resolve(
        (message.records || []).map((record) => ({
          ...record,
          timestamp: record.timestamp instanceof Date ? record.timestamp : new Date(record.timestamp),
        })),
      )
    })

    // 子进程崩溃/退出：本次请求降级为空，主进程继续运行
    child.on('exit', () => {
      child = null
      failAllPending('worker exited')
    })

    return child
  }

  /**
   * 在隔离进程中扫描一个时间窗口
   * @param {Date} start - 窗口开始（含）
   * @param {Date} end - 窗口结束（不含）
   * @param {{strictScan?: boolean, windowKey?: string, windowStart?: Date}} [scanOptions] - 严格扫描；同一次补数的窗口
   * @returns {Promise<Array<object>>} 用量记录；隔离进程不可用时为空数组
   */
  function runDshScanInWorker(start, end, { strictScan = false, windowKey, windowStart } = {}) {
    return new Promise((resolve, reject) => {
      const fail = () => strictScan ? reject(unavailable()) : resolve([])
      if (disposed) {
        fail()
        return
      }
      let requestChild
      try {
        requestChild = ensureChild()
      } catch (error) {
        logger.warn(`DSH usage worker failed to start: ${error?.message || error}`)
        fail()
        return
      }

      const id = nextId
      nextId += 1

      const timer = setTimeout(() => {
        pending.delete(id)
        logger.warn(`DSH usage worker timed out after ${timeoutMs}ms; restarting worker`)
        try {
          requestChild.kill()
        } catch {
          // 已被回收
        }
        if (child === requestChild) child = null
        fail()
      }, timeoutMs)

      pending.set(id, { resolve, reject, timer, strictScan })

      try {
        requestChild.postMessage({
          id,
          start: start.toISOString(),
          end: end.toISOString(),
          homeDir,
          env: defaultEnv,
          ...(platform ? { platform } : {}),
          ...(strictScan ? {strictScan:true} : {}),
          ...(windowKey ? { windowKey, windowStart: new Date(windowStart ?? start).toISOString() } : {}),
        })
      } catch (error) {
        pending.delete(id)
        clearTimeout(timer)
        logger.warn(`DSH usage worker postMessage failed: ${error?.message || error}`)
        fail()
      }
    })
  }

  /** 一次补数结束后释放窗口；子进程没启动过就不为它启动 */
  runDshScanInWorker.releaseWindow = (windowKey) => {
    if (!child || !windowKey) return
    try {
      child.postMessage({ type: 'releaseWindow', windowKey })
    } catch {
      // 子进程已退出，无需释放
    }
  }

  /** 应用退出时释放：结束子进程，等待中的请求按原有降级规则了结 */
  runDshScanInWorker.dispose = async () => {
    disposed = true
    const current = child
    child = null
    failAllPending(null)
    if (current) {
      try { current.kill() } catch { /* 已退出 */ }
    }
  }

  return runDshScanInWorker
}

module.exports = { createDshWorkerRunner, DEFAULT_TIMEOUT_MS }
