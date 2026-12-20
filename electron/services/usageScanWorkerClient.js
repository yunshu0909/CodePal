/**
 * 用量日志扫描 worker 客户端
 *
 * 负责：
 * - 懒启动并复用 Electron utilityProcess（跑 usageScanWorker.js）
 * - 请求/响应配对、超时与崩溃兜底
 * - **失败语义与 DSH 不同**：子进程启动失败 / 扫描抛错 / 超时 / 崩溃一律 reject，
 *   由调用方（fillDay）按现有逻辑记成该来源该天 failed，绝不能伪装成空数组或 0
 * - 失败后下一次请求自动重启子进程继续扫
 *
 * @module electron/services/usageScanWorkerClient
 */
const path = require('path')
const { pickScanEnv } = require('./usageSourceScan')

/** 默认单次扫描超时：整份大日志最坏情况约数十秒，留足余量 */
const DEFAULT_TIMEOUT_MS = 120000

const WORKER_UNAVAILABLE = 'USAGE_SCAN_WORKER_UNAVAILABLE'
const WORKER_TIMEOUT = 'USAGE_SCAN_WORKER_TIMEOUT'
const WORKER_FAILED = 'USAGE_SCAN_WORKER_FAILED'

/** @param {string} code @param {string} [message] @returns {Error} */
function stableError(code, message = code) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * 创建「在 utilityProcess 里跑用量日志扫描」的执行器
 *
 * @param {object} [options] - 配置
 * @param {string} [options.homeDir] - 默认用户主目录（请求未带时使用）
 * @param {object} [options.env] - 默认环境变量（请求未带时使用）
 * @param {number} [options.timeoutMs] - 单次超时
 * @param {() => object} [options.forkFn] - 启动子进程的工厂（测试注入）
 * @param {Function} [options.setTimeoutFn] - 计时器工厂（测试注入）
 * @param {Function} [options.clearTimeoutFn] - 清除计时器（测试注入）
 * @param {object} [options.logger] - 日志器
 * @returns {(request: object) => Promise<Array<object>>} 扫描执行器（附带 releaseWindow / dispose）
 */
function createUsageScanWorkerRunner(options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const setTimer = typeof options.setTimeoutFn === 'function' ? options.setTimeoutFn : setTimeout
  const clearTimer = typeof options.clearTimeoutFn === 'function' ? options.clearTimeoutFn : clearTimeout
  const logger = options.logger || console
  const forkFn = options.forkFn || (() => {
    const { utilityProcess } = require('electron')
    return utilityProcess.fork(path.join(__dirname, 'usageScanWorker.js'), [], {
      serviceName: 'usage-scan',
    })
  })

  let child = null
  let nextId = 1
  const pending = new Map()

  /**
   * 结束所有等待中的请求（失败而不是空数组）
   * @param {string} code - 稳定错误码
   * @param {string|null} reason - 告警原因；null 表示正常退出不告警
   */
  function failAllPending(code, reason) {
    const dropped = pending.size
    for (const [, entry] of pending) {
      clearTimer(entry.timer)
      entry.reject(stableError(code))
    }
    pending.clear()

    if (dropped > 0 && reason) {
      logger.warn(`Usage scan worker unavailable (${reason}); affected source/day marked failed`)
    }
  }

  /**
   * 确保子进程存活
   * @returns {object} 子进程句柄
   */
  function ensureChild() {
    if (child) return child

    const spawned = forkFn()
    child = spawned

    spawned.on('message', (message) => {
      const entry = pending.get(message?.id)
      if (!entry) return

      pending.delete(message.id)
      clearTimer(entry.timer)

      if (!message.ok) {
        const detail = message.error
        const text = typeof detail?.message === 'string' && detail.message ? detail.message : WORKER_FAILED
        const error = new Error(text)
        if (typeof detail?.code === 'string' && detail.code) error.code = detail.code
        logger.warn(`Usage scan worker returned error: ${text}${detail?.code ? ` (${detail.code})` : ''}`)
        entry.reject(error)
        return
      }

      if (!Array.isArray(message.records)) {
        logger.warn('Usage scan worker returned invalid records payload')
        entry.reject(stableError(WORKER_FAILED))
        return
      }

      entry.resolve(
        message.records.map((record) => ({
          ...record,
          timestamp: record?.timestamp instanceof Date ? record.timestamp : new Date(record?.timestamp),
        }))
      )
    })

    // 只处理当前子进程的退出：超时后被替换掉的旧子进程晚到的 exit 不能误伤新进程的请求
    spawned.on('exit', () => {
      if (child !== spawned) return
      child = null
      failAllPending(WORKER_UNAVAILABLE, 'worker exited')
    })

    return child
  }

  /**
   * 在隔离进程中扫描一个来源的时间窗口
   * @param {object} request - 扫描请求
   * @param {string} request.source - 来源 id（claude / codex / dsh / agy / zcode / kimi / minimax / codepal）
   * @param {Date} request.start - 窗口开始（含）
   * @param {Date} request.end - 窗口结束（不含）
   * @param {string} [request.homeDir] - 用户主目录
   * @param {object} [request.env] - 环境变量（只挑扫描需要的路径变量传给子进程）
   * @param {boolean} [request.strictScan] - 严格扫描
   * @param {string|null} [request.windowKey] - 同一次 fillRange 的窗口标识
   * @param {Date|string|null} [request.windowStart] - 窗口上下文起点
   * @returns {Promise<Array<object>>} 用量记录；任何失败都 reject
   */
  function runUsageScanInWorker(request = {}) {
    return new Promise((resolve, reject) => {
      let requestChild
      try {
        requestChild = ensureChild()
      } catch (error) {
        logger.warn(`Usage scan worker failed to start: ${error?.message || error}`)
        reject(stableError(WORKER_UNAVAILABLE))
        return
      }

      const id = nextId
      nextId += 1

      const timer = setTimer(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        logger.warn(`Usage scan worker timed out after ${timeoutMs}ms; restarting worker`)
        try {
          requestChild.kill()
        } catch {
          // 已被回收
        }
        if (child === requestChild) child = null
        reject(stableError(WORKER_TIMEOUT))
      }, timeoutMs)

      pending.set(id, { resolve, reject, timer })

      try {
        const start = request.start instanceof Date ? request.start : new Date(request.start)
        const end = request.end instanceof Date ? request.end : new Date(request.end)
        const windowStart = request.windowStart
          ? new Date(request.windowStart)
          : null
        requestChild.postMessage({
          id,
          source: request.source,
          start: start.toISOString(),
          end: end.toISOString(),
          homeDir: request.homeDir ?? options.homeDir,
          env: pickScanEnv(request.env ?? options.env ?? {}),
          strictScan: request.strictScan !== false,
          windowKey: request.windowKey ?? null,
          windowStart: windowStart && !Number.isNaN(windowStart.getTime()) ? windowStart.toISOString() : null,
        })
      } catch (error) {
        pending.delete(id)
        clearTimer(timer)
        if (child === requestChild) child = null
        try {
          requestChild.kill()
        } catch {
          // 已退出
        }
        logger.warn(`Usage scan worker postMessage failed: ${error?.message || error}`)
        reject(stableError(WORKER_UNAVAILABLE))
      }
    })
  }

  /** 释放某个 fillRange 的窗口上下文；子进程没启动过就不为它启动 */
  runUsageScanInWorker.releaseWindow = (windowKey) => {
    if (!child || !windowKey) return
    try {
      child.postMessage({ type: 'releaseWindow', windowKey })
    } catch {
      // 子进程已退出，无需释放
    }
  }

  /** 应用退出时释放：结束子进程，等待中的请求按失败了结，绝不冒充空数组 */
  runUsageScanInWorker.dispose = async () => {
    const current = child
    child = null
    failAllPending(WORKER_UNAVAILABLE, null)
    if (current) {
      try {
        current.kill()
      } catch {
        // 已退出
      }
    }
  }

  return runUsageScanInWorker
}

module.exports = {
  createUsageScanWorkerRunner,
  DEFAULT_TIMEOUT_MS,
  WORKER_UNAVAILABLE,
  WORKER_TIMEOUT,
  WORKER_FAILED,
}