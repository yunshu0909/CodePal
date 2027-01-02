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
 * 本进程按 windowKey 创建并复用（见 usageScanWindows），结果与主进程逐条一致。
 *
 * 协议：父进程 postMessage({ id, source, start, end, homeDir, env, platform?, strictScan, windowKey, windowStart })；
 * 本进程回 { id, ok:true, records, unfinished? } 或 { id, ok:false, error:{ code?, message } }；
 * unfinished 表示有记录还在写，这段时间可能没到齐。
 * { id, type:'earliest', source, homeDir, env, platform? } 找这个来源最早有记录的那天，回 { id, ok:true, earliest }。
 * 另支持 { type:'releaseWindow', windowKey } 在 fillRange 结束后释放窗口上下文。
 *
 * @module electron/services/usageScanWorker
 */
const { createUsageSourceScanner, pickScanEnv } = require('./usageSourceScan')
const { MAX_WINDOW_CONTEXTS, createScanWindows } = require('./usageScanWindows')

/**
 * 创建一条扫描请求的处理函数（便于单测注入窗口上下文工厂）
 * @param {object} [deps] - 依赖注入
 * @param {Function} [deps.createWindowContextFn] - 窗口上下文工厂
 * @param {Function} [deps.scanSourceFn] - 自定义来源扫描（测试用）
 * @returns {(message: object) => Promise<object>} 请求处理函数
 */
function createUsageScanRequestHandler({ createWindowContextFn, scanSourceFn } = {}) {
  const windows = createScanWindows({ createWindowContextFn })

  function scannerFor(message) {
    const rawEnv = message.env && typeof message.env === 'object' ? message.env : {}
    const scanEnv = pickScanEnv(rawEnv)
    // APPDATA 不进跨进程白名单（避免带出无关变量），Windows 子进程里照 dshUsageWorker 从自身环境兜底
    if (!scanEnv.APPDATA) {
      const appData = typeof rawEnv.APPDATA === 'string' && rawEnv.APPDATA
        ? rawEnv.APPDATA
        : process.env.APPDATA
      if (typeof appData === 'string' && appData) scanEnv.APPDATA = appData
    }
    return createUsageSourceScanner({
      homeDir: message.homeDir,
      env: scanEnv,
      ...(message.platform ? { platform: message.platform } : {}),
    })
  }

  /** @param {object} message @returns {Promise<{records: Array<object>, unfinished?: true}>} 可以跨进程传的用量记录 */
  async function scanRecords(message) {
    const context = windows.contextFor(message)
    let unfinished = false
    const options = {
      ...(context ? { windowContext: context } : {}),
      strictScan: message.strictScan !== false,
      onUnfinished: () => {
        unfinished = true
      },
    }
    const scan = scanSourceFn || scannerFor(message).scanSource
    const records = await scan(message.source, new Date(message.start), new Date(message.end), options)
    if (!Array.isArray(records)) throw Error('INVALID_SCAN_RESULT')
    return {
      records: records.map((record) => ({
        ...record,
        timestamp: record?.timestamp instanceof Date ? record.timestamp.toISOString() : record?.timestamp,
      })),
      ...(unfinished ? { unfinished } : {}),
    }
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object') {
      return { ok: false, error: { code: 'USAGE_SCAN_WORKER_FAILED', message: 'INVALID_WORKER_MESSAGE' } }
    }

    if (message.type === 'releaseWindow') {
      if (message.windowKey) windows.release(message.windowKey)
      return { type: 'released', windowKey: message.windowKey || null }
    }

    const id = message.id
    try {
      if (message.type === 'earliest') {
        return { id, ok: true, earliest: await scannerFor(message).earliestOf(message.source) }
      }
      return { id, ok: true, ...(await scanRecords(message)) }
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