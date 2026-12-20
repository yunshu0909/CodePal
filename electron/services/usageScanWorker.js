/**
 * 用量日志扫描 worker 入口（运行在 Electron utilityProcess 中）
 *
 * 为什么需要独立进程：主进程每次后台刷新都要把今天的大日志整份同步解析，
 * 事件循环被占住时快车道的缓存读接口、IPC 回复也跟着变慢。放到子进程后主进程保持响应。
 *
 * 失败语义：与 DSH 的 fail-soft 不同，这里**绝不把失败伪装成空数组**。
 * 扫描抛错回 { ok:false, error }，由客户端 reject，交给 fillDay 记成该来源该天 failed。
 *
 * 窗口上下文：同一次主进程 fillRange 会带同一个 windowKey 连续扫多天，
 * 本进程按 windowKey 创建并复用 createLogScanWindowContext，结果与主进程逐条一致。
 *
 * 协议：父进程 postMessage({ id, source, start, end, homeDir, env, platform?, strictScan, windowKey, windowStart })；
 * 本进程回 { id, ok:true, records } 或 { id, ok:false, error:{ code?, message } }。
 * 另支持 { type:'releaseWindow', windowKey } 在 fillRange 结束后释放窗口上下文。
 *
 * @module electron/services/usageScanWorker
 */
const { createLogScanWindowContext } = require('../logScanner')
const { createUsageSourceScanner, pickScanEnv } = require('./usageSourceScan')

/** 子进程里同时保留的窗口上下文上限，防止主进程漏发释放时无界增长 */
const MAX_WINDOW_CONTEXTS = 16

/**
 * 创建一条扫描请求的处理函数（便于单测注入窗口上下文工厂）
 * @param {object} [deps] - 依赖注入
 * @param {Function} [deps.createWindowContextFn] - 窗口上下文工厂
 * @param {Function} [deps.scanSourceFn] - 自定义来源扫描（测试用）
 * @returns {(message: object) => Promise<object>} 请求处理函数
 */
function createUsageScanRequestHandler({ createWindowContextFn = createLogScanWindowContext, scanSourceFn } = {}) {
  const windows = new Map()

  function windowContextFor(message) {
    if (!message.windowKey) return null
    if (windows.has(message.windowKey)) {
      const hit = windows.get(message.windowKey)
      // 刷新 LRU 顺序
      windows.delete(message.windowKey)
      windows.set(message.windowKey, hit)
      return hit
    }
    const candidate = message.windowStart ? new Date(message.windowStart) : new Date(message.start)
    const windowStart = Number.isNaN(candidate.getTime()) ? new Date(message.start) : candidate
    const context = createWindowContextFn(windowStart)
    windows.set(message.windowKey, context)
    if (windows.size > MAX_WINDOW_CONTEXTS) {
      const oldestKey = windows.keys().next().value
      windows.delete(oldestKey)
    }
    return context
  }

  function defaultScanSource(message) {
    const rawEnv = message.env && typeof message.env === 'object' ? message.env : {}
    const scanEnv = pickScanEnv(rawEnv)
    // APPDATA 不进跨进程白名单（避免带出无关变量），Windows 子进程里照 dshUsageWorker 从自身环境兜底
    if (!scanEnv.APPDATA) {
      const appData = typeof rawEnv.APPDATA === 'string' && rawEnv.APPDATA
        ? rawEnv.APPDATA
        : process.env.APPDATA
      if (typeof appData === 'string' && appData) scanEnv.APPDATA = appData
    }
    const scanner = createUsageSourceScanner({
      homeDir: message.homeDir,
      env: scanEnv,
      ...(message.platform ? { platform: message.platform } : {}),
    })
    return (source, start, end, options) => scanner.scanSource(source, start, end, options)
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object') {
      return { ok: false, error: { code: 'USAGE_SCAN_WORKER_FAILED', message: 'INVALID_WORKER_MESSAGE' } }
    }

    if (message.type === 'releaseWindow') {
      if (message.windowKey) windows.delete(message.windowKey)
      return { type: 'released', windowKey: message.windowKey || null }
    }

    const id = message.id
    try {
      const start = new Date(message.start)
      const end = new Date(message.end)
      const context = windowContextFor(message)
      const options = {
        ...(context ? { windowContext: context } : {}),
        strictScan: message.strictScan !== false,
      }
      const scan = scanSourceFn || defaultScanSource(message)
      const records = await scan(message.source, start, end, options)
      if (!Array.isArray(records)) throw Error('INVALID_SCAN_RESULT')

      return {
        id,
        ok: true,
        records: records.map((record) => ({
          ...record,
          timestamp: record?.timestamp instanceof Date ? record.timestamp.toISOString() : record?.timestamp,
        })),
      }
    } catch (error) {
      return {
        id,
        ok: false,
        error: {
          code: typeof error?.code === 'string' && error.code ? error.code : null,
          message:
            typeof error?.message === 'string' && error.message
              ? error.message
              : 'USAGE_SCAN_WORKER_FAILED',
        },
      }
    }
  }

  return handleMessage
}

const defaultHandler = createUsageScanRequestHandler()

/**
 * 处理一条扫描/释放窗口请求
 * @param {object} message - 请求
 * @returns {Promise<object>} 响应
 */
function handleUsageScanRequest(message) {
  return defaultHandler(message)
}

/**
 * 绑定父进程消息通道
 * @param {object} parentPort - Electron utilityProcess 的 parentPort
 */
function attachUsageScanWorker(parentPort) {
  parentPort.on('message', async (event) => {
    const message = event?.data
    if (!message || typeof message !== 'object') return
    if (message.type !== 'releaseWindow' && typeof message.id === 'undefined') return

    const response = await handleUsageScanRequest(message)

    try {
      parentPort.postMessage(response)
    } catch {
      // 父进程已退出：丢弃结果即可
    }
  })
}

if (process.parentPort) {
  attachUsageScanWorker(process.parentPort)
}

module.exports = {
  MAX_WINDOW_CONTEXTS,
  createUsageScanRequestHandler,
  handleUsageScanRequest,
  attachUsageScanWorker,
}