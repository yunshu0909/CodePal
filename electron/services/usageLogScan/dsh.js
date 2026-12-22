/**
 * 用量日志扫描 · dsh
 *
 * 负责：DSH 会话日志（zstd 多帧容器）：文件索引、逐帧读行、独立进程扫描入口、最早用量日期探测
 *
 * 由 usageLogScanService 统一对外导出（B2-8 按数据源拆分，行为不变）。
 *
 * @module electron/services/usageLogScan/dsh
 */
const path = require('path')
const os = require('os')
const scanFs = require('../../scanFs')
const { pathExists, toBeijingDateKey } = require('./common')
const { pathKey } = require('../../platform/toolPaths')

/** DSH 会话日志文件名（两代格式） */
const DSH_LOG_NAME_REGEX = /^session(?:\.v\d+)?\.jsonl\.zstd$/i

/**
 * DSH 日志时间范围索引：path → { mtimeMs, sizeBytes, createdAtMs }
 *
 * 逐日重算（累计至今会走 100+ 天）时，每天都要判断"哪些日志可能落在这天"。
 * 只按 mtime 下界筛的话，历史每一天都会命中全部日志并整份读取；
 * 这里按 header 的 createdAt 补一个上界，并把结果缓存下来，避免重复读首帧。
 */
const dshLogIndex = new Map()

/** 索引条目上限，超过即整体重建，避免长期运行时无界增长；定得比会话数小会一直重建，等于没有缓存 */
const DSH_LOG_INDEX_MAX_ENTRIES = 50000

/** 会话创建时间在第一帧里，先只读文件开头这么多；第一帧更长时再整份读 */
const HEAD_BYTES = 256 * 1024

/** zstdFrames 模块只加载一次 */
let dshZstdModulePromise = null

/** zstdFrames 的同步句柄（Node 24 起支持 require(ESM)） */
let dshZstdModuleSync = null

/** dshUsageRecords 的同步句柄 */
let dshRecordsModuleSync = null

/**
 * 同步加载 zstdFrames 模块
 *
 * 扫描主路径要求同步消费行序列（逐帧产出），因此优先用 require(ESM)。
 * @returns {object} 模块导出
 */
function requireZstdModuleSync() {
  if (!dshZstdModuleSync) {
    dshZstdModuleSync = require('../zstdFrames.mjs')
  }
  return dshZstdModuleSync
}

/**
 * 同步加载 dshUsageRecords 模块
 * @returns {object} 模块导出
 */
function requireDshRecordsModuleSync() {
  if (!dshRecordsModuleSync) {
    dshRecordsModuleSync = require('../dshUsageRecords.mjs')
  }
  return dshRecordsModuleSync
}

/**
 * 懒加载 DSH zstd 解压模块（ESM）
 * @returns {Promise<object>}
 */
function loadDshZstdModule() {
  if (!dshZstdModulePromise) {
    dshZstdModulePromise = import('../zstdFrames.mjs')
  }
  return dshZstdModulePromise
}

/**
 * 文件开头一段；够装下第一帧时不用把整份压缩体读进来
 * @param {string} filePath - 日志路径
 * @returns {Buffer}
 */
function readHeadSync(filePath) {
  const fsSync = require('fs')
  const handle = fsSync.openSync(filePath, 'r')
  try {
    const head = Buffer.allocUnsafe(HEAD_BYTES)
    return head.subarray(0, fsSync.readSync(handle, head, 0, HEAD_BYTES, 0))
  } finally {
    fsSync.closeSync(handle)
  }
}

/**
 * 第一帧里的会话头
 * @param {string} filePath - 日志路径
 * @param {number} sizeBytes - 文件大小
 * @param {object} deps - 依赖注入（readFileFn 给了就整份读）
 * @returns {object|null}
 */
function readDshHeader(filePath, sizeBytes, deps) {
  const firstFrameFn = deps.decompressFirstFrameFn || requireZstdModuleSync().decompressFirstFrame
  const headerIn = (buffer) => {
    const line = String(firstFrameFn(buffer)).split('\n').find((text) => text.trim())
    return line ? JSON.parse(line) : null
  }
  if (deps.readFileFn) return headerIn(deps.readFileFn(filePath))
  return headerIn(readHeadSync(filePath)) || (sizeBytes > HEAD_BYTES ? headerIn(require('fs').readFileSync(filePath)) : null)
}

/**
 * 取会话日志的创建时刻（只解首帧 header），带缓存
 *
 * 用于判断"这个日志是否可能含窗口内事件"：createdAt 是事件时间的安全下界。
 * 读不到时返回 null，调用方按"可能包含"处理（宁可多读不可漏算）。
 *
 * @param {string} filePath - 日志路径
 * @param {number} sizeBytes - 文件大小（缓存键的一部分）
 * @param {number} mtimeMs - 修改时间毫秒（缓存键的一部分）
 * @param {object} [deps] - 依赖注入
 * @returns {number|null} 创建时刻毫秒
 */
function readDshCreatedAt(filePath, sizeBytes, mtimeMs, deps = {}) {
  const cached = dshLogIndex.get(filePath)
  if (cached && cached.mtimeMs === mtimeMs && cached.sizeBytes === sizeBytes) {
    return cached.createdAtMs
  }

  // 索引只增不减会随会话数长期增长；超过上限时整体丢弃重建（成本仅一次首帧读取）
  if (dshLogIndex.size > DSH_LOG_INDEX_MAX_ENTRIES) {
    dshLogIndex.clear()
  }

  let createdAtMs = null

  try {
    const createdAt = Number(readDshHeader(filePath, sizeBytes, deps)?.createdAt)
    if (Number.isFinite(createdAt)) createdAtMs = createdAt
  } catch {
    createdAtMs = null
  }

  dshLogIndex.set(filePath, { mtimeMs, sizeBytes, createdAtMs })
  return createdAtMs
}

/**
 * 递归列出一个根目录下的全部会话日志
 *
 * 读不了的目录 / 文件数：严格扫描（用量日历）时不能把缺了一块的结果当完整的一天存下来；
 * 扫描途中被删掉的（ENOENT）不算，那是正常的会话清理。
 *
 * @param {string} basePath - 根目录
 * @param {object} deps - 依赖注入
 * @returns {Promise<{candidates: Array<{path: string, mtime: Date, sizeBytes: number}>, failed: number}>}
 */
async function walkDshSessionLogs(basePath, deps) {
  const fs = deps.fsPromises || scanFs
  const maxDepth = typeof deps.maxDepth === 'number' ? deps.maxDepth : 6
  const candidates = []
  let failed = 0

  /**
   * @param {string} currentPath - 当前目录
   * @param {number} depth - 当前深度
   * @returns {Promise<void>}
   */
  async function walk(currentPath, depth) {
    if (depth > maxDepth) return

    let entries
    try {
      entries = await fs.readdir(currentPath, { withFileTypes: true })
    } catch (error) {
      if (error?.code !== 'ENOENT') failed += 1
      return
    }

    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name)

      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1)
        continue
      }

      if (!entry.isFile() || !DSH_LOG_NAME_REGEX.test(entry.name)) continue

      try {
        const stat = await fs.stat(fullPath)
        candidates.push({ path: fullPath, mtime: stat.mtime, mtimeMs: stat.mtimeMs, sizeBytes: stat.size })
      } catch (error) {
        if (error?.code !== 'ENOENT') failed += 1
      }
    }
  }

  await walk(basePath, 0)
  return { candidates, failed }
}

/**
 * 同一个窗口只列一次目录；列得不完整的不记，下一天再列
 * @param {string} basePath - 根目录
 * @param {object} deps - 依赖注入
 * @returns {Promise<{candidates: Array<object>, failed: number}>}
 */
async function dshSessionLogsOf(basePath, deps) {
  const memo = deps.windowContext?.memo
  const key = `dsh:files:${basePath}`
  if (memo?.has(key)) return memo.get(key)
  const listed = await walkDshSessionLogs(basePath, deps)
  if (listed.failed === 0) memo?.set(key, listed)
  return listed
}

/**
 * 列出可能与窗口重叠的 DSH 会话日志
 *
 * 重叠判据（两端都是安全边界，不会漏算）：
 * - 文件最后写入时间 < 窗口起点 → 不可能含窗口内事件
 * - 会话创建时间 ≥ 窗口结束 → 不可能含窗口内事件
 *
 * @param {string} basePath - ~/.dsh/sessions
 * @param {Date} startTime - 窗口起点
 * @param {Date} [endTime] - 窗口终点
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<Array<{path: string, mtime: Date, mtimeMs: number, size: number, createdAtMs: number|null}>>}
 */
async function listDshSessionLogs(basePath, startTime, endTime, deps = {}) {
  const { candidates, failed } = await dshSessionLogsOf(basePath, deps)
  if (deps.strictScan && failed > 0) throw new Error('DSH_LOG_ENUMERATION_FAILED')

  const startMs = startTime instanceof Date ? startTime.getTime() : Number.NEGATIVE_INFINITY
  const endMs = endTime instanceof Date ? endTime.getTime() : Number.POSITIVE_INFINITY
  const found = []

  for (const candidate of candidates) {
    const mtimeMs = candidate.mtime.getTime()
    if (mtimeMs < startMs) continue

    const createdAtMs = readDshCreatedAt(candidate.path, candidate.sizeBytes, mtimeMs, deps)
    if (createdAtMs !== null && createdAtMs >= endMs) continue

    found.push({ path: candidate.path, mtime: candidate.mtime, mtimeMs: candidate.mtimeMs, size: candidate.sizeBytes, createdAtMs })
  }

  return found
}

/**
 * 同步读取 DSH 日志的压缩字节
 *
 * 先读后解：读失败要立刻抛出（由调用方按文件粒度跳过），不能藏在惰性生成器里。
 * 压缩体只有 MB 级，可以整份持有；真正大的是解压后的正文，那部分才需要逐帧流式。
 *
 * @param {string} filePath - 日志路径
 * @param {object} [deps] - 依赖注入（测试用；`readFileFn` 必须同步返回 Buffer）
 * @returns {Buffer} 压缩字节
 */
function readDshBufferSync(filePath, deps = {}) {
  const readFileFn = deps.readFileFn || require('fs').readFileSync
  const raw = readFileFn(filePath)

  if (!Buffer.isBuffer(raw)) {
    throw new TypeError('DSH 日志读取必须同步返回 Buffer')
  }

  return raw
}

/**
 * 逐帧解压并产出非空行
 *
 * 峰值内存只与单帧相关；跨帧保留半行残片，避免把一行的 JSON 切断。
 *
 * @param {Buffer} buffer - 压缩字节
 * @param {object} [deps] - 依赖注入
 * @returns {Generator<string>} 非空行
 */
function* iterateDshLines(buffer, deps = {}) {
  const iterateFn = deps.iterateFramesFn || requireZstdModuleSync().iterateZstdFrames

  // pending 保存上一帧末尾那段"还没有换行"的半行，必须拼到下一帧首段，
  // 否则帧边界落在行中间时该行会整条丢失（用量静默漏计）。
  let pending = ''

  for (const frame of iterateFn(buffer)) {
    const parts = String(frame).split('\n')
    parts[0] = pending + parts[0]
    pending = parts.pop() ?? ''

    for (const part of parts) {
      if (part.trim()) yield part
    }
  }

  if (pending.trim()) yield pending
}

/** 一份文件的全部时段 */
const EVER = [new Date(-8.64e15), new Date(8.64e15)]

/** 看末尾（同 usageFileWriting 的 jsonlEnd）：最后一帧只写了一半算没写完；时间在压缩里，只看得到读出来的那几条 */
const zstdEnd = (filePath) => ({
  cut: requireZstdModuleSync().splitZstdFrames(require('fs').readFileSync(filePath)).torn,
  until: -Infinity,
})

/**
 * 一份会话日志在 [start, end) 的用量；有窗口上下文时整份只读一遍，之后按天取
 * @param {object} item - listDshSessionLogs 给的文件
 * @param {Date} start - 开始（含）
 * @param {Date} end - 结束（不含）
 * @param {Function} collectFn - 解析器
 * @param {object} deps - 依赖注入
 * @returns {Promise<{found: Array<object>, read: boolean}>} read 表示这次真的读了文件
 */
async function recordsOfDshFile(item, start, end, collectFn, deps) {
  let read = false
  const collect = (from, to) => {
    read = true
    // 先读（立即暴露错误），再逐帧交给解析器消费
    const lines = iterateDshLines(readDshBufferSync(item.path, deps), deps)
    return Array.from(collectFn([{ path: item.path, lines }], from, to) || [])
  }
  if (!deps.windowContext || item.size === undefined) return { found: collect(start, end), read }
  const rows = await deps.windowContext.fileRecords('dsh').between(item, start.getTime(), end.getTime(), () =>
    collect(...EVER).map((record) => ({ at: record.timestamp.getTime(), record })), { onUnfinished: deps.onUnfinished, endOf: zstdEnd })
  return { found: rows.map((row) => row.record), read }
}

/** 隔离进程执行器；由主进程启动时注入 */
let dshIsolatedRunner = null

/**
 * 注入隔离进程执行器（主进程启动时调用一次）
 * @param {((start: Date, end: Date) => Promise<Array<object>>)|null} runner - 执行器
 */
function setDshIsolatedRunner(runner) {
  dshIsolatedRunner = typeof runner === 'function' ? runner : null
}

/** 一次补数结束，通知子进程释放它的窗口（没走子进程时什么都不做） */
function releaseDshWindow(windowKey) {
  dshIsolatedRunner?.releaseWindow?.(windowKey)
}

/**
 * 扫描 DSH 会话日志并提取用量记录
 *
 * 生产默认走**隔离进程**：本机实测「重日重算之后紧接着做原生 zstd 解压」会让 Electron
 * 原生层 SIGTRAP（JS 无法捕获）。隔离后子进程崩溃不再拖垮主进程，只是本次窗口降级为无 DSH 数据。
 * 未注入执行器时（单元测试）走进程内实现。
 *
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入（测试用）
 * @returns {Promise<Array<object>>} 用量记录；失败时为空数组
 */
async function scanDshLogs(start, end, deps = {}) {
  if (dshIsolatedRunner && deps.useDshIsolation !== false) {
    try {
      if (!deps.strictScan) return await dshIsolatedRunner(start, end)
      const inWindow = deps.windowKey ? { windowKey: deps.windowKey, windowStart: deps.windowStart } : {}
      return await dshIsolatedRunner(start, end, { strictScan: true, ...inWindow, onUnfinished: deps.onUnfinished })
    } catch (error) {
      if (deps.strictScan) throw error
      return []
    }
  }

  return scanDshLogsInProcess(start, end, deps)
}

/**
 * 进程内扫描实现（worker 内部与单元测试使用）
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入（测试用）
 * @returns {Promise<Array<object>>} 用量记录；失败时为空数组
 */
async function scanDshLogsInProcess(start, end, deps = {}) {
  try {
    const pathExistsFn = deps.pathExistsFn || pathExists
    const homeDir = deps.homeDir || os.homedir()
    const listFn = deps.listDshSessionLogsFn || listDshSessionLogs
    // 主来源只读 ~/.dsh/sessions；补充来源通过 deps.dshRoots 传入它自己的一组根目录
    const basePaths = Array.isArray(deps.dshRoots)
      ? deps.dshRoots
      : [path.join(homeDir, '.dsh', 'sessions')]

    const activePaths = []
    const seenRoots = new Set()
    for (const basePath of basePaths) {
      if (!basePath) continue
      const rootKey = pathKey(basePath, { platform: deps.platform })
      if (seenRoots.has(rootKey)) continue
      seenRoots.add(rootKey)
      if (await pathExistsFn(basePath)) activePaths.push(basePath)
    }
    if (activePaths.length === 0) return []

    const listed = []
    for (const basePath of activePaths) {
      const items = await listFn(basePath, start, end, deps)
      for (const item of items || []) listed.push(item)
    }
    // 下界预筛在扫描层再兜一次，避免自定义列实现漏筛；同一路径只保留一次
    const seenPaths = new Set()
    const eligible = []
    for (const item of listed) {
      if (!item?.path) continue
      if (item.mtime instanceof Date && item.mtime < start) continue
      const fileKey = pathKey(item.path, { platform: deps.platform })
      if (seenPaths.has(fileKey)) continue
      seenPaths.add(fileKey)
      eligible.push(item)
    }
    if (eligible.length === 0) return []

    const dshModule = requireDshRecordsModuleSync()
    const collectFn = deps.collectRecordsFn || dshModule.collectDshUsageRecords

    // 逐文件、逐帧处理：读一个、解一帧、解析一帧、立刻释放。
    // 峰值内存只与单帧相关，不会把几十 MB 会话正文同时压在内存里。
    const selected = dshModule.selectHighestGenerationFiles(eligible)
    const records = []
    // 同一 session id 出现在多个根目录时，读完后按总 Token 最大的一份去重（不提前按目录名丢）
    const recordsBySession = new Map()
    const sessionOrder = []
    const anonymousRecords = []
    const totalTokens = (list) => (list || []).reduce(
      (sum, record) => sum + (record.input || 0) + (record.output || 0) + (record.cacheRead || 0) + (record.cacheCreate || 0),
      0
    )
    let failedFiles = 0

    for (const item of selected) {
      let readFile = true
      try {
        const { found: fileRecords, read } = await recordsOfDshFile(item, start, end, collectFn, deps)
        readFile = read
        const folder = path.basename(path.dirname(String(item.path || '')))
        const pathSessionId = /^session-/i.test(folder) ? folder.slice('session-'.length) : null
        const sessionId = fileRecords.find((record) => typeof record?.sessionId === 'string' && record.sessionId.trim())?.sessionId
          || pathSessionId
        if (sessionId) {
          if (!recordsBySession.has(sessionId)) sessionOrder.push(sessionId)
          const current = recordsBySession.get(sessionId)
          if (!current || totalTokens(fileRecords) > totalTokens(current)) {
            recordsBySession.set(sessionId, fileRecords)
          }
        } else {
          for (const record of fileRecords) anonymousRecords.push(record)
        }
      } catch {
        // 单文件读取/解压失败静默跳过
        failedFiles += 1
      }

      // 读过文件就让出一次事件循环：逐帧流式已把单文件峰值压到帧级，
      // 但一个窗口要连续解压几十个文件；让出后 GC 有机会回收，避免原生解压在高水位下崩溃。
      if (readFile) await new Promise((resolve) => setImmediate(resolve))
    }
    for (const sessionId of sessionOrder) {
      for (const record of recordsBySession.get(sessionId) || []) records.push(record)
    }
    for (const record of anonymousRecords) records.push(record)

    // 与 Claude 截断同款：降级留痕但不阻断。
    // 否则「日志全读失败」与「确实没有 DSH 用量」对用户完全无法区分。
    if (failedFiles > 0) {
      if (deps.strictScan) throw new Error('DSH_LOG_FILES_UNREADABLE')
      console.warn(`DSH usage scan degraded: ${failedFiles}/${selected.length} log files unreadable`)
    }

    return records
  } catch (error) {
    if (deps.strictScan) throw error
    return []
  }
}

/**
 * 找 DSH 日志中最早的日期（北京时区）
 *
 * 会话 header（含 createdAt）是文件第一行、也是第一帧，因此只解首帧即可，
 * 不必为探测起点解压全部会话正文。
 *
 * @param {string} dshBasePath - ~/.dsh/sessions
 * @param {object} [deps] - 依赖注入（测试用）
 * @returns {Promise<string|null>} YYYY-MM-DD 或 null
 */
async function findEarliestDshDate(dshBasePath, deps = {}) {
  const listFn = deps.listDshSessionLogsFn || listDshSessionLogs
  const readFileFn = deps.readFileFn || require('fs/promises').readFile
  const decompressFirstFrameFn = deps.decompressFirstFrameFn
    || (await loadDshZstdModule()).decompressFirstFrame

  const roots = Array.isArray(dshBasePath) ? dshBasePath : [dshBasePath]
  const listed = []
  const seen = new Set()
  for (const root of roots) {
    if (!root) continue
    const items = await listFn(root, new Date(0), undefined, deps)
    for (const item of items || []) {
      if (!item?.path) continue
      const key = pathKey(item.path, { platform: deps.platform })
      if (seen.has(key)) continue
      seen.add(key)
      listed.push(item)
    }
  }
  let earliest = null

  for (const item of listed) {
    if (Number.isFinite(item.createdAtMs)) {
      if (earliest === null || item.createdAtMs < earliest) earliest = item.createdAtMs
      continue
    }
    try {
      const raw = await readFileFn(item.path)
      const headerLine = String(decompressFirstFrameFn(raw)).split('\n').find((line) => line.trim())
      if (!headerLine) continue

      const header = JSON.parse(headerLine)
      const createdAt = Number(header?.createdAt)
      if (Number.isFinite(createdAt) && (earliest === null || createdAt < earliest)) {
        earliest = createdAt
      }
    } catch {
      // 单文件失败跳过，不影响其余候选
    }
  }

  return earliest === null ? null : toBeijingDateKey(new Date(earliest))
}

module.exports = {
  listDshSessionLogs,
  iterateDshLines,
  setDshIsolatedRunner,
  releaseDshWindow,
  scanDshLogs,
  scanDshLogsInProcess,
  findEarliestDshDate,
}
