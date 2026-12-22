/**
 * 用量日志扫描 · Kimi Code（新版 npm 与旧版 Python CLI 两代格式）
 *
 * 负责：只读递归扫描 Kimi Code 新版/旧版 sessions 下名为 wire.jsonl 的文件，解析用量行、
 * 去重、时间窗口过滤与最早用量日期探测。
 *
 * @module electron/services/usageLogScan/kimi
 */
const path = require('path')
const os = require('os')
const { toBeijingDateKey, toSafeInt } = require('./common')
const { writtenUntil } = require('../../usageFileWriting')

const KIMI_DEFAULT_MODEL = 'kimi-for-coding'
const KIMI_WIRE_FILENAME = 'wire.jsonl'

/**
 * Kimi 要扫描的数据根目录（新版 + 旧版）。
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [options] - 依赖注入
 * @returns {string[]}
 */
function kimiRoots({ homeDir = os.homedir(), env = process.env, pathImpl = path } = {}) {
  const baseHome = typeof homeDir === 'string' && homeDir ? homeDir : os.homedir()
  const envObj = env && typeof env === 'object' ? env : {}
  const roots = []

  const newHomeOverride = typeof envObj.KIMI_CODE_HOME === 'string' ? envObj.KIMI_CODE_HOME.trim() : ''
  roots.push(newHomeOverride || pathImpl.join(baseHome, '.kimi-code'))

  const oldShareOverride = typeof envObj.KIMI_SHARE_DIR === 'string' ? envObj.KIMI_SHARE_DIR.trim() : ''
  roots.push(oldShareOverride || pathImpl.join(baseHome, '.kimi'))

  return Array.from(new Set(roots))
}

function isMissingPathError(error) {
  const code = error && typeof error === 'object' ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function resolveFs(deps) {
  return deps.fsPromises || require('fs/promises')
}

function direntName(entry) {
  if (typeof entry === 'string') return entry
  return entry && typeof entry === 'object' ? entry.name : ''
}

function direntIsDirectory(entry) {
  return Boolean(entry && typeof entry === 'object' && typeof entry.isDirectory === 'function' && entry.isDirectory())
}

function direntIsFile(entry) {
  return Boolean(entry && typeof entry === 'object' && typeof entry.isFile === 'function' && entry.isFile())
}

function mtimeMsOf(stat) {
  if (!stat || typeof stat !== 'object') return null
  if (typeof stat.mtimeMs === 'number') return stat.mtimeMs
  if (stat.mtime instanceof Date) return stat.mtime.getTime()
  if (typeof stat.mtime === 'number') return stat.mtime
  return null
}

/**
 * 从 wire.jsonl 路径提取 session 目录名。
 * 新版：sessions/<project>/<session>/agents/<agentId>/wire.jsonl → <session>
 * 旧版：sessions/<workdir>/<session>/wire.jsonl → <session>
 * @param {string} filePath - wire.jsonl 路径
 * @returns {string}
 */
function extractKimiSessionId(filePath) {
  if (typeof filePath !== 'string' || !filePath) return 'unknown-kimi-session'
  const segments = filePath.split(/[\\/]/).filter(Boolean)
  if (segments.length === 0) return 'unknown-kimi-session'

  const agentsIndex = segments.lastIndexOf('agents')
  if (agentsIndex > 0 && segments[agentsIndex - 1] !== 'sessions') {
    return segments[agentsIndex - 1] || 'unknown-kimi-session'
  }

  const parent = segments.length >= 2 ? segments[segments.length - 2] : ''
  return parent || 'unknown-kimi-session'
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 解析新版用量记录（context.append_loop_event / event.type = step.end）。
 * @param {object} record - wire 行对象
 * @param {string} filePath - 文件路径
 * @param {number} lineNumber - 行号（1 起）
 * @param {string|null} currentModel - 同一文件里此前找到的模型名
 * @returns {object|null} 内部条目：{record, date}
 */
function parseNewKimiRecord(record, filePath, lineNumber, currentModel) {
  if (record.type !== 'context.append_loop_event') return null
  const event = record.event
  if (!event || typeof event !== 'object' || event.type !== 'step.end') return null

  const usage = event.usage
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  if (usage.inputOther === undefined || usage.inputOther === null) return null
  if (usage.output === undefined || usage.output === null) return null

  if (typeof record.time !== 'number' || !Number.isFinite(record.time) || record.time <= 0) return null
  const date = new Date(record.time)
  if (Number.isNaN(date.getTime())) return null

  const sessionId = extractKimiSessionId(filePath)
  const eventModel = isNonEmptyString(event.model) ? event.model.trim() : ''
  let model = KIMI_DEFAULT_MODEL
  if (eventModel) {
    model = eventModel
  } else if (isNonEmptyString(currentModel)) {
    model = currentModel.trim()
  }

  const uuid = isNonEmptyString(event.uuid) ? event.uuid.trim() : ''
  const messageId = uuid ? `kimi:${uuid}` : `kimi:${filePath}:${lineNumber}`

  return {
    record: {
      timestamp: date.toISOString(),
      model,
      provider: 'moonshot',
      input: toSafeInt(usage.inputOther),
      output: toSafeInt(usage.output),
      cacheRead: toSafeInt(usage.inputCacheRead === undefined ? usage.input_cache_read : usage.inputCacheRead),
      cacheCreate: toSafeInt(
        usage.inputCacheCreation === undefined
          ? usage.input_cache_creation
          : usage.inputCacheCreation
      ),
      sessionId,
      messageId,
      project: null,
    },
    date,
  }
}

/**
 * 解析旧版用量记录（WireMessageRecord：顶层 timestamp 秒 + message envelope StatusUpdate）。
 * @param {object} record - wire 行对象
 * @param {string} filePath - 文件路径
 * @param {number} lineNumber - 行号（1 起）
 * @param {string|null} currentModel - 同一文件里此前找到的模型名
 * @returns {object|null} 内部条目：{record, date}
 */
function parseOldKimiRecord(record, filePath, lineNumber, currentModel) {
  const envelope = record.message
  if (!envelope || typeof envelope !== 'object' || envelope.type !== 'StatusUpdate') return null

  const payload = envelope.payload && typeof envelope.payload === 'object' ? envelope.payload : null
  if (!payload) return null

  const usage = payload.token_usage
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  if (usage.input_other === undefined || usage.input_other === null) return null
  if (usage.output === undefined || usage.output === null) return null

  // 旧版 WireFile 写的是 time.time() 秒（float），统一转成毫秒；兼容已经是毫秒的值
  if (typeof record.timestamp !== 'number' || !Number.isFinite(record.timestamp) || record.timestamp <= 0) {
    return null
  }
  const timestampMs = record.timestamp < 1e12 ? record.timestamp * 1000 : record.timestamp
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return null

  const sessionId = extractKimiSessionId(filePath)
  const model = isNonEmptyString(currentModel) ? currentModel.trim() : KIMI_DEFAULT_MODEL
  const providerMessageId = isNonEmptyString(payload.message_id) ? payload.message_id.trim() : ''
  const messageId = providerMessageId
    ? `kimi:${providerMessageId}`
    : `kimi:${filePath}:${lineNumber}`

  return {
    record: {
      timestamp: date.toISOString(),
      model,
      provider: 'moonshot',
      input: toSafeInt(usage.input_other),
      output: toSafeInt(usage.output),
      cacheRead: toSafeInt(usage.input_cache_read),
      cacheCreate: toSafeInt(usage.input_cache_creation),
      sessionId,
      messageId,
      project: null,
    },
    date,
  }
}

/**
 * 解析一个 wire.jsonl 文件内容，支持两代格式。
 * @param {string} content - 文件内容
 * @param {string} filePath - 文件路径
 * @returns {Array<{record: object, date: Date}>}
 */
function parseKimiFileContent(content, filePath) {
  const entries = []
  const lines = String(content).split(/\r?\n/)
  let currentModel = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim()) continue

    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue

    if (
      (record.type === 'profile.bind' || record.type === 'config.update')
      && isNonEmptyString(record.modelAlias)
    ) {
      currentModel = record.modelAlias.trim()
    }

    if (record.type === 'context.append_message') {
      const message = record.message
      if (message && typeof message === 'object') {
        const attributes = message.attributes && typeof message.attributes === 'object'
          ? message.attributes
          : null
        if (attributes && isNonEmptyString(attributes.model)) {
          currentModel = attributes.model.trim()
        } else if (isNonEmptyString(message.model)) {
          currentModel = message.model.trim()
        }
      }
    }

    if (
      record.type === 'context.append_loop_event'
      && record.event
      && typeof record.event === 'object'
      && record.event.type === 'step.end'
      && isNonEmptyString(record.event.model)
    ) {
      currentModel = record.event.model.trim()
    }

    const lineNumber = index + 1
    const parsedNew = parseNewKimiRecord(record, filePath, lineNumber, currentModel)
    if (parsedNew) {
      entries.push(parsedNew)
      continue
    }

    const parsedOld = parseOldKimiRecord(record, filePath, lineNumber, currentModel)
    if (parsedOld) {
      entries.push(parsedOld)
    }
  }

  return entries
}

/**
 * 判断 Kimi 是否在本机存在。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<'present'|'missing'>}
 */
async function kimiStatus(deps = {}) {
  const fs = resolveFs(deps)
  const roots = kimiRoots(deps)

  for (const root of roots) {
    let stat
    try {
      stat = await fs.stat(root)
    } catch (error) {
      if (isMissingPathError(error)) continue
      throw error
    }
    if (stat && typeof stat.isDirectory === 'function' && stat.isDirectory()) {
      return 'present'
    }
  }

  return 'missing'
}

/**
 * 递归列出 roots 下 sessions/ 里名为 wire.jsonl 的文件。
 * @param {object} deps - 依赖注入
 * @param {{strict?: boolean}} [options] - 选项
 * @returns {Promise<string[]>}
 */
async function listKimiWireFiles(deps, options = {}) {
  const fs = resolveFs(deps)
  const pathImpl = deps.pathImpl || path
  const roots = kimiRoots(deps)
  const result = []
  const seen = new Set()

  async function walk(dirPath) {
    let entries
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true })
    } catch (error) {
      if (isMissingPathError(error)) return
      if (options.strict) throw error
      return
    }

    const sorted = Array.from(entries || []).sort((a, b) => direntName(a).localeCompare(direntName(b)))
    for (const entry of sorted) {
      const name = direntName(entry)
      if (!name) continue
      const fullPath = pathImpl.join(dirPath, name)

      let isDir = direntIsDirectory(entry)
      let isFile = direntIsFile(entry)

      if (typeof entry === 'string') {
        try {
          const stat = await fs.stat(fullPath)
          isDir = Boolean(stat && typeof stat.isDirectory === 'function' && stat.isDirectory())
          isFile = Boolean(stat && typeof stat.isFile === 'function' && stat.isFile())
        } catch (error) {
          if (isMissingPathError(error)) continue
          if (options.strict) throw error
          continue
        }
      }

      if (isDir) {
        await walk(fullPath)
      } else if (isFile && name === KIMI_WIRE_FILENAME && !seen.has(fullPath)) {
        seen.add(fullPath)
        result.push(fullPath)
      }
    }
  }

  for (const root of roots) {
    await walk(pathImpl.join(root, 'sessions'))
  }

  return result
}

/**
 * 收集 Kimi 文件里的用量条目；同一 messageId 保留最后一条。
 * @param {object} deps - 依赖注入
 * @param {{strict?: boolean, startMs?: number, endMs?: number}} [options] - 选项
 * @returns {Promise<Array<{record: object, date: Date}>>}
 */
async function collectKimiEntries(deps, options = {}) {
  const fs = resolveFs(deps)
  const files = await listKimiWireFiles(deps, options)
  const byMessageId = new Map()

  for (const filePath of files) {
    let stat = null
    if (typeof options.startMs === 'number') {
      try {
        stat = await fs.stat(filePath)
      } catch (error) {
        if (isMissingPathError(error)) continue
        if (options.strict) throw error
        continue
      }
      const mtimeMs = mtimeMsOf(stat)
      if (mtimeMs !== null && mtimeMs < options.startMs) continue
    }

    let content
    try {
      content = await fs.readFile(filePath, 'utf-8')
    } catch (error) {
      if (isMissingPathError(error)) continue
      if (options.strict) throw error
      continue
    }

    const entries = parseKimiFileContent(content, filePath)
    for (const entry of entries) {
      byMessageId.set(entry.record.messageId, entry)
    }
    // 还在写、又还没写到这段时间的末尾：可能没到齐
    if (
      deps.onUnfinished && stat
      && !entries.some((entry) => entry.date.getTime() >= options.endMs)
      && typeof writtenUntil({ path: filePath, mtimeMs: stat.mtimeMs, size: stat.size }) === 'number'
    ) deps.onUnfinished()
  }

  return Array.from(byMessageId.values())
}

/**
 * 扫描 Kimi Code（新版 + 旧版）日志，只返回 timestamp 落在 [start, end) 的记录。
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<Array<object>>}
 */
async function scanKimiLogs(start, end, deps = {}) {
  if (!(start instanceof Date) || Number.isNaN(start.getTime())) return []
  if (!(end instanceof Date) || Number.isNaN(end.getTime())) return []

  const startMs = start.getTime()
  const endMs = end.getTime()
  const entries = await collectKimiEntries(deps, {
    strict: deps.strictScan === true,
    startMs,
    endMs,
  })

  const result = []
  for (const entry of entries) {
    const ts = entry.date.getTime()
    if (ts >= startMs && ts < endMs) {
      result.push(entry.record)
    }
  }
  return result
}

/**
 * 最早一条 Kimi 用量记录的北京日期 'YYYY-MM-DD'，没有就返回 null。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<string|null>}
 */
async function findEarliestKimiDate(deps = {}) {
  const entries = await collectKimiEntries(deps, {
    strict: deps.strictScan === true,
  })

  let earliest = null
  for (const entry of entries) {
    if (!earliest || entry.date.getTime() < earliest.getTime()) {
      earliest = entry.date
    }
  }

  return earliest ? toBeijingDateKey(earliest) : null
}

module.exports = {
  kimiRoots,
  kimiStatus,
  scanKimiLogs,
  findEarliestKimiDate,
}