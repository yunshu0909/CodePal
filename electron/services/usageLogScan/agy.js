/**
 * 用量日志扫描 · agy（Antigravity CLI）
 *
 * 负责：只读扫描 ~/.gemini/antigravity-cli/brain/<conv>/.system_generated/logs/transcript_full.jsonl，
 * 解析用量行、去重、时间窗口过滤与最早用量日期探测。
 *
 * @module electron/services/usageLogScan/agy
 */
const path = require('path')
const os = require('os')
const scanFs = require('../../scanFs')
const { forEachLineWithKey } = require('../../usageLineReader')
const { toBeijingDateKey, toSafeInt } = require('./common')

const AGY_MODEL_SUFFIX_REGEX = /-(?:low|medium|high|xhigh|max)$/i

/**
 * agy 要扫描的数据根目录（brain 目录）。
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [options] - 依赖注入
 * @returns {string[]}
 */
function agyRoots({ homeDir = os.homedir(), env = process.env, pathImpl = path } = {}) {
  const baseHome = typeof homeDir === 'string' && homeDir ? homeDir : os.homedir()
  return [pathImpl.join(baseHome, '.gemini', 'antigravity-cli', 'brain')]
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
  if (typeof entry === 'string') return true
  return Boolean(entry && typeof entry === 'object' && typeof entry.isDirectory === 'function' && entry.isDirectory())
}

function mtimeMsOf(stat) {
  if (!stat || typeof stat !== 'object') return null
  if (typeof stat.mtimeMs === 'number') return stat.mtimeMs
  if (stat.mtime instanceof Date) return stat.mtime.getTime()
  if (typeof stat.mtime === 'number') return stat.mtime
  return null
}

/**
 * 把 agy 模型名末尾的思考等级后缀去掉。
 * @param {string} model - 原始模型名
 * @returns {string}
 */
function normalizeAgyModel(model) {
  if (typeof model !== 'string') return ''
  const trimmed = model.trim()
  const stripped = trimmed.replace(AGY_MODEL_SUFFIX_REGEX, '')
  return stripped || trimmed
}

/**
 * 解析一行 agy transcript_full.jsonl。
 * 只认带 input_tokens 的用量行；坏行/字段缺失返回 null。
 * @param {string} line - JSONL 行
 * @returns {{date: Date, model: string, input: number, output: number, cacheRead: number, stepIndex: string}|null}
 */
function parseAgyLine(line) {
  if (typeof line !== 'string' || !line.trim()) return null

  let data
  try {
    data = JSON.parse(line)
  } catch {
    return null
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  if (!Object.prototype.hasOwnProperty.call(data, 'input_tokens')) return null
  if (data.input_tokens === undefined || data.input_tokens === null) return null
  if (data.output_tokens === undefined || data.output_tokens === null) return null
  if (data.step_index === undefined || data.step_index === null || data.step_index === '') return null
  // CHECKPOINT / DONE 这类步骤有正用量但不写模型名：照样计 Token，模型记 unknown（费用列为缺价，Astra 1-1）
  const rawModel = typeof data.model === 'string' && data.model.trim() ? data.model : 'unknown'

  const rawCreatedAt = data.created_at
  if (typeof rawCreatedAt !== 'string' && typeof rawCreatedAt !== 'number') return null
  const date = new Date(rawCreatedAt)
  if (Number.isNaN(date.getTime())) return null

  const stepIndex = typeof data.step_index === 'number' || typeof data.step_index === 'string'
    ? String(data.step_index)
    : null
  if (stepIndex === null) return null

  return {
    date,
    model: normalizeAgyModel(rawModel),
    input: toSafeInt(data.input_tokens),
    output: toSafeInt(data.output_tokens),
    cacheRead: toSafeInt(data.cache_read_tokens),
    stepIndex,
  }
}

/**
 * 判断 agy 是否在本机存在。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<'present'|'missing'>}
 */
async function agyStatus(deps = {}) {
  const fs = resolveFs(deps)
  const roots = agyRoots(deps)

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
 * 列出所有 agy 会话的 transcript_full.jsonl。
 * 只看 brain/<conv>/.system_generated/logs/transcript_full.jsonl，不读同目录 transcript.jsonl 与 chunks/。
 * @param {object} deps - 依赖注入
 * @param {{strict?: boolean, startMs?: number}} [options] - 选项
 * @returns {Promise<Array<{path: string, sessionId: string}>>}
 */
async function listAgyTranscriptFiles(deps, options = {}) {
  const fs = deps.fsPromises || scanFs
  const pathImpl = deps.pathImpl || path
  const roots = agyRoots(deps)
  const files = []

  for (const root of roots) {
    let entries
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch (error) {
      if (isMissingPathError(error)) continue
      if (options.strict) throw error
      continue
    }

    const sorted = Array.from(entries || []).sort((a, b) => direntName(a).localeCompare(direntName(b)))
    for (const entry of sorted) {
      if (!direntIsDirectory(entry)) continue
      const sessionId = direntName(entry)
      if (!sessionId) continue

      const filePath = pathImpl.join(
        root,
        sessionId,
        '.system_generated',
        'logs',
        'transcript_full.jsonl'
      )

      let stat
      try {
        stat = await fs.stat(filePath)
      } catch (error) {
        if (isMissingPathError(error)) continue
        if (options.strict) throw error
        continue
      }

      const mtimeMs = mtimeMsOf(stat)
      if (
        typeof options.startMs === 'number'
        && mtimeMs !== null
        && mtimeMs < options.startMs
      ) {
        continue
      }

      files.push({ path: filePath, sessionId, mtimeMs, size: typeof stat?.size === 'number' ? stat.size : null })
    }
  }

  return files
}

/** 用量行都有这个键；正文里的同名文字前后是 \\"，对不上 */
const USAGE_KEY = Buffer.from('"input_tokens"')

/**
 * 读出一份 transcript 的全部用量；同一 step_index 保留最后一条。
 * @param {object} deps - 依赖注入（给了 fsPromises 就整份读，测试用）
 * @param {{path: string, sessionId: string}} file - 文件
 * @returns {Promise<Array<{at: number, entry: object}>>}
 */
async function readAgyFile(deps, file) {
  const latestByStep = new Map()
  const keep = (line) => {
    const parsed = parseAgyLine(line)
    if (parsed) latestByStep.set(parsed.stepIndex, parsed)
  }
  if (deps.fsPromises) for (const line of String(await deps.fsPromises.readFile(file.path, 'utf-8')).split(/\r?\n/)) keep(line)
  else await forEachLineWithKey(file.path, USAGE_KEY, keep)
  return Array.from(latestByStep.values(), (parsed) => ({
    at: parsed.date.getTime(),
    entry: { ...parsed, sessionId: file.sessionId },
  }))
}

/**
 * 这个窗口里的文件清单：同一个窗口只列一次目录，列失败的不记
 * @param {object} deps - 依赖注入
 * @param {{strict?: boolean}} options - 选项
 * @returns {Promise<Array<object>>}
 */
function agyFilesOf(deps, options) {
  const memo = deps.windowContext?.memo
  if (!memo) return listAgyTranscriptFiles(deps, options)
  if (!memo.has('agy:files')) {
    memo.set('agy:files', listAgyTranscriptFiles(deps, { strict: options.strict }).catch((error) => {
      memo.delete('agy:files')
      throw error
    }))
  }
  return memo.get('agy:files')
}

/**
 * 收集 agy 文件里落在一段时间的用量条目。
 * @param {object} deps - 依赖注入；windowContext 在时每份文件只读一遍
 * @param {{strict?: boolean, startMs?: number, endMs?: number}} [options] - 选项
 * @returns {Promise<Array<{date: Date, model: string, input: number, output: number, cacheRead: number, stepIndex: string, sessionId: string}>>}
 */
async function collectAgyEntries(deps, { strict, startMs = -Infinity, endMs = Infinity } = {}) {
  const records = deps.windowContext?.fileRecords('agy')
  const entries = []
  for (const file of await agyFilesOf(deps, { strict, startMs })) {
    if (file.mtimeMs !== null && file.mtimeMs < startMs) continue
    let rows
    try {
      rows = records && file.mtimeMs !== null && file.size !== null
        ? await records.between(file, startMs, endMs, () => readAgyFile(deps, file), deps)
        : await readAgyFile(deps, file)
    } catch (error) {
      if (isMissingPathError(error)) continue
      if (strict) throw error
      continue
    }
    for (const { at, entry } of rows) if (at >= startMs && at < endMs) entries.push(entry)
  }
  return entries
}

function toAgyRecord(entry) {
  return {
    timestamp: entry.date.toISOString(),
    model: entry.model,
    provider: 'google',
    input: entry.input,
    output: entry.output,
    cacheRead: entry.cacheRead,
    cacheCreate: 0,
    sessionId: entry.sessionId,
    messageId: `agy:${entry.sessionId}:${entry.stepIndex}`,
    project: null,
  }
}

/**
 * 扫描 agy 日志，只返回 timestamp 落在 [start, end) 的记录。
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<Array<object>>}
 */
async function scanAgyLogs(start, end, deps = {}) {
  if (!(start instanceof Date) || Number.isNaN(start.getTime())) return []
  if (!(end instanceof Date) || Number.isNaN(end.getTime())) return []

  const startMs = start.getTime()
  const endMs = end.getTime()
  const entries = await collectAgyEntries(deps, { strict: deps.strictScan === true, startMs, endMs })

  const byMessageId = new Map()
  for (const entry of entries) {
    const record = toAgyRecord(entry)
    byMessageId.set(record.messageId, record)
  }

  return Array.from(byMessageId.values())
}

/**
 * 最早一条 agy 用量记录的北京日期 'YYYY-MM-DD'，没有就返回 null。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<string|null>}
 */
async function findEarliestAgyDate(deps = {}) {
  const entries = await collectAgyEntries(deps, {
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
  agyRoots,
  agyStatus,
  scanAgyLogs,
  findEarliestAgyDate,
}