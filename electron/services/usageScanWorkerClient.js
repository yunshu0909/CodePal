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

/** 子进程运行必需的基础系统变量（其余如 API 密钥一律不继承） */
const WORKER_PROCESS_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
]

const STABLE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/

/** @param {object} [env] @returns {object} 只含系统运行白名单 + 扫描路径变量的子进程环境 */
function pickWorkerProcessEnv(env = process.env) {
  const picked = {}
  if (!env || typeof env !== 'object') return picked
  for (const key of WORKER_PROCESS_ENV_KEYS) {
    const value = env[key]
    if (typeof value === 'string' && value) picked[key] = value
  }
  return { ...picked, ...pickScanEnv(env) }
}

/** @param {object} [env] @returns {{serviceName: string, env: object}} utilityProcess.fork 的最小环境选项 */
function createWorkerForkOptions(env = process.env) {
  return { serviceName: 'usage-scan', env: pickWorkerProcessEnv(env) }
}

/** @param {object} [detail] @returns {string} 只允许稳定错误码进日志，其余记 UNKNOWN */
function stableLogCode(detail) {
  if (typeof detail?.code === 'string' && STABLE_CODE.test(detail.code)) return detail.code
  if (typeof detail?.message === 'string' && STABLE_CODE.test(detail.message)) return detail.message
  return 'UNKNOWN'
}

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
 * @param {string} [options.platform] - 覆盖平台（测试用）
 * @param {number} [options.timeoutMs] - 单次超时
 * @param {() => object} [options.forkFn] - 启动子进程的工厂（测试注入）
 * @param {Function} [options.setTimeoutFn] - 计时器工厂（测试注入）
 * @param {Function} [options.clearTimeoutFn] - 清除计时器（测试注入）
 * @param {object} [options.logger] - 日志器
 * @returns {(request: object) => Promise<Array<object>>} 扫描执行器（附带 earliest / releaseWindow / dispose）
 */
function createUsageScanWorkerRunner(options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const setTimer = typeof options.setTimeoutFn === 'function' ? options.setTimeoutFn : setTimeout
  const clearTimer = typeof options.clearTimeoutFn === 'function' ? options.clearTimeoutFn : clearTimeout
  const logger = options.logger || console
  const forkFn = options.forkFn || (() => {
    const { utilityProcess } = require('electron')
    return utilityProcess.fork(
      path.join(__dirname, 'usageScanWorker.js'),
      [],
      createWorkerForkOptions(process.env)
    )
  })

  let child = null
  let disposed = false
  let nextId = 1
  const pending = new Map()

  /** @returns {Error} 退出态下被打断的请求错误（不伪装成空数组 / 0，且不落盘 failed） */
  function disposedError() {
    const error = stableError(WORKER_UNAVAILABLE)
    error.disposed = true
    return error
  }

  /**
   * 结束所有等待中的请求（失败而不是空数组）
   * @param {string} code - 稳定错误码
   * @param {string|null} reason - 告警原因；null 表示正常退出不告警
   */
  function failAllPending(code, reason) {
    const dropped = pending.size
    for (const [, entry] of pending) {
      clearTimer(entry.timer)
      const error = stableError(code)
      if (disposed) error.disposed = true
      entry.reject(error)
    }
    pending.clear()

    if (dropped > 0 && reason) {
      logger.warn(`Usage scan worker unavailable (${reason}); affected source/day marked failed`)
    }
  }

  /**
   * 结束某个子进程实例上的在途请求（超时 / 发消息异常 / 崩溃时避免其他请求干等）
   * @param {object} targetChild - 被放弃的子进程句柄
   * @param {string} code - 稳定错误码
   * @param {string} [reason] - 告警原因
   */
  function failPendingForChild(targetChild, code, reason) {
    let dropped = 0
    for (const [id, entry] of pending) {
      if (entry.child !== targetChild) continue
      pending.delete(id)
      clearTimer(entry.timer)
      const error = stableError(code)
      if (disposed) error.disposed = true
      entry.reject(error)
      dropped += 1
    }
    if (dropped > 0 && reason) {
      logger.warn(`Usage scan worker unavailable (${reason}); affected source/day marked failed`)
    }
  }

  /**
   * 确保子进程存活
   * @returns {object} 子进程句柄
   */
  function ensureChild() {
    if (disposed) throw disposedError()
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
        logger.warn(`Usage scan worker returned error (${stableLogCode(detail)})`)
        entry.reject(error)
        return
      }

      const value = entry.decode(message)
      if (value === undefined) {
        logger.warn('Usage scan worker returned invalid payload')
        entry.reject(stableError(WORKER_FAILED))
        return
      }
      entry.resolve(value)
    })

    // 只处理当前子进程的退出：超时后被替换掉的旧子进程晚到的 exit 不能误伤新进程的请求
    spawned.on('exit', () => {
      if (child !== spawned) return
      child = null
      failPendingForChild(spawned, WORKER_UNAVAILABLE, 'worker exited')
    })

    return child
  }

  /**
   * 发一条请求给子进程并等回话
   * @param {() => object} buildMessage - 消息内容（不含 id）；拼不出来按子进程不可用处理
   * @param {(message: object) => any} decode - 从回话里取结果；返回 undefined 表示回话不对
   * @returns {Promise<any>} 任何失败都 reject
   */
  function send(buildMessage, decode) {
    return new Promise((resolve, reject) => {
      if (disposed) {
        reject(disposedError())
        return
      }
      let requestChild
      try {
        requestChild = ensureChild()
      } catch (error) {
        if (error?.disposed) {
          reject(error)
          return
        }
        logger.warn('Usage scan worker failed to start; affected source/day marked failed')
        reject(stableError(WORKER_UNAVAILABLE))
        return
      }

      const id = nextId
      nextId += 1

      const timer = setTimer(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        logger.warn(`Usage scan worker timed out after ${timeoutMs}ms; restarting worker`)
        if (child === requestChild) child = null
        try {
          requestChild.kill()
        } catch {
          // 已被回收
        }
        reject(stableError(WORKER_TIMEOUT))
        failPendingForChild(requestChild, WORKER_UNAVAILABLE, 'worker restarted after timeout')
      }, timeoutMs)

      pending.set(id, { resolve, reject, decode, timer, child: requestChild })

      try {
        requestChild.postMessage({ id, ...buildMessage() })
      } catch {
        pending.delete(id)
        clearTimer(timer)
        if (child === requestChild) child = null
        try {
          requestChild.kill()
        } catch {
          // 已退出
        }
        failPendingForChild(requestChild, WORKER_UNAVAILABLE, 'worker restarted after postMessage failure')
        logger.warn('Usage scan worker postMessage failed; restarting worker')
        reject(stableError(WORKER_UNAVAILABLE))
      }
    })
  }

  /** @param {object} request @returns {object} 这条请求要看哪个主目录、哪几个目录覆盖变量 */
  const whereOf = (request) => ({
    source: request.source,
    homeDir: request.homeDir ?? options.homeDir,
    env: pickScanEnv(request.env ?? options.env ?? {}),
    ...(request.platform ?? options.platform ? { platform: request.platform ?? options.platform } : {}),
  })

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
    const buildMessage = () => {
      const windowStart = request.windowStart ? new Date(request.windowStart) : null
      return {
        ...whereOf(request),
        start: new Date(request.start).toISOString(),
        end: new Date(request.end).toISOString(),
        strictScan: request.strictScan !== false,
        windowKey: request.windowKey ?? null,
        windowStart: windowStart && !Number.isNaN(windowStart.getTime()) ? windowStart.toISOString() : null,
      }
    }
    return send(buildMessage, ({ records }) =>
      Array.isArray(records)
        ? records.map((record) => ({
            ...record,
            timestamp: record?.timestamp instanceof Date ? record.timestamp : new Date(record?.timestamp),
          }))
        : undefined
    )
  }

  /**
   * 在隔离进程中找一个来源最早有记录的那天（要读几千个文件头，不占主进程）
   * @param {{source: string, homeDir?: string, env?: object, platform?: string}} request - 来源和目录
   * @returns {Promise<string|null>} YYYY-MM-DD；没有记录为 null；任何失败都 reject
   */
  runUsageScanInWorker.earliest = (request = {}) =>
    send(
      () => ({ type: 'earliest', ...whereOf(request) }),
      ({ earliest }) => (earliest === null || typeof earliest === 'string' ? earliest : undefined)
    )

  /** 释放某个 fillRange 的窗口上下文；子进程没启动过就不为它启动 */
  runUsageScanInWorker.releaseWindow = (windowKey) => {
    if (disposed || !child || !windowKey) return
    try {
      child.postMessage({ type: 'releaseWindow', windowKey })
    } catch {
      // 子进程已退出，无需释放
    }
  }

  /** 应用退出时释放：结束子进程，等待中的请求按失败了结，绝不冒充空数组 */
  runUsageScanInWorker.dispose = async () => {
    if (disposed) return
    disposed = true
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
  createWorkerForkOptions,
  pickWorkerProcessEnv,
  DEFAULT_TIMEOUT_MS,
  WORKER_UNAVAILABLE,
  WORKER_TIMEOUT,
  WORKER_FAILED,
}