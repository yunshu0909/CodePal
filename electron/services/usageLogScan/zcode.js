/**
 * 用量日志扫描 · ZCode
 *
 * 负责：读取本机 ZCode CLI 的 SQLite 用量库（只读）：
 * 状态检查、窗口扫描、最早用量日期探测。
 *
 * 本机口径核对（~/.zcode/cli/db/db.sqlite，model_usage）：
 * - started_at / completed_at 都是毫秒时间戳（13 位，如 1796026028672）。
 * - 本机 completed 行 provider_total_tokens = input_tokens + output_tokens，
 *   而 raw_usage_json 里 inputTokens 就是 input_tokens、另有独立 cacheReadTokens，
 *   说明 input_tokens 已包含缓存读。
 * - 本机 16 条 completed 行 cache_creation_input_tokens 全为 0，单看真库无法区分
 *   cache_creation 是否含在 input_tokens；ZCode 源码 usageFromPayload 把
 *   inputTokens 当输入侧总数（缺失时才用 cacheRead + cacheWrite 兜底），
 *   因此口径按「input_tokens 同时包含 cache_read 与 cache_creation」处理，
 *   两者都从 input_tokens 扣除，避免重复计缓存。
 *
 * @module electron/services/usageLogScan/zcode
 */
const fsp = require('fs/promises')
const path = require('path')
const os = require('os')
const { toBeijingDateKey, toSafeInt } = require('./common')
const { withReadOnlyDb, presenceOf } = require('./sqliteRead')

const MODEL_USAGE_TABLE = 'model_usage'

/**
 * ZCode 库文件路径（绝对路径）
 * 默认 `<home>/.zcode/cli/db/db.sqlite`；尊重 ZCODE_STORAGE_DIR / ZCODE_HOME。
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [options]
 * @returns {string[]}
 */
function zcodeRoots({ homeDir = os.homedir(), env = process.env, pathImpl = path } = {}) {
  const envRoot = [env?.ZCODE_STORAGE_DIR, env?.ZCODE_HOME].find(
    (value) => typeof value === 'string' && value.length > 0
  )
  if (envRoot) {
    if (pathImpl.basename(envRoot) === 'cli') {
      return [pathImpl.join(envRoot, 'db', 'db.sqlite')]
    }
    return [pathImpl.join(envRoot, 'cli', 'db', 'db.sqlite')]
  }
  return [pathImpl.join(homeDir, '.zcode', 'cli', 'db', 'db.sqlite')]
}

/**
 * 判断 ZCode 用量库是否存在
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [deps]
 * @returns {Promise<'present'|'missing'>}
 */
async function zcodeStatus(deps = {}) {
  return presenceOf(zcodeRoots(deps))
}

/**
 * 判断表是否存在
 * @param {object} db
 * @param {string} table
 * @returns {boolean}
 */
function hasTable(db, table) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)
  return Boolean(row)
}

/**
 * 读取表列名
 * @param {object} db
 * @param {string} table
 * @returns {Set<string>}
 */
function getColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name))
}

/**
 * 查询窗口内 completed 用量并换算成统一记录
 * @param {object} db
 * @param {number} startMs
 * @param {number} endMs
 * @returns {Array<object>}
 */
function queryZcodeRecords(db, startMs, endMs) {
  if (!hasTable(db, MODEL_USAGE_TABLE)) return []
  const columns = getColumns(db, MODEL_USAGE_TABLE)
  const sessionColumn = columns.has('session_id') ? 'session_id' : 'NULL AS session_id'
  const rows = db
    .prepare(
      `SELECT id,
              COALESCE(completed_at, started_at) AS ts,
              provider_id,
              model_id,
              input_tokens,
              output_tokens,
              cache_read_input_tokens,
              cache_creation_input_tokens,
              ${sessionColumn}
       FROM ${MODEL_USAGE_TABLE}
       WHERE status = 'completed'
         AND COALESCE(completed_at, started_at) >= ?
         AND COALESCE(completed_at, started_at) < ?
       ORDER BY ts ASC, id ASC`
    )
    .all(startMs, endMs)

  const records = []
  const seen = new Set()
  for (const row of rows) {
    const ts = Number(row.ts)
    if (!Number.isFinite(ts)) continue
    const messageId = `zcode:${row.id}`
    if (seen.has(messageId)) continue
    seen.add(messageId)

    const cacheRead = toSafeInt(row.cache_read_input_tokens)
    const cacheCreate = toSafeInt(row.cache_creation_input_tokens)
    // 口径：ZCode 的 input_tokens 含缓存读、缓存写，input 口径要求不含缓存
    const input = Math.max(0, toSafeInt(row.input_tokens) - cacheRead - cacheCreate)

    records.push({
      timestamp: new Date(ts).toISOString(),
      model: row.model_id == null ? 'unknown' : String(row.model_id),
      provider: row.provider_id == null ? 'unknown' : String(row.provider_id),
      input,
      output: toSafeInt(row.output_tokens),
      cacheRead,
      cacheCreate,
      sessionId: row.session_id == null ? null : String(row.session_id),
      messageId,
      project: null,
    })
  }
  return records
}

/**
 * 扫描 ZCode 用量库，只返回 [start, end) 内的 completed 记录
 * @param {Date} start
 * @param {Date} end
 * @param {{homeDir?: string, env?: object, pathImpl?: object, strictScan?: boolean, tmpDir?: string}} [deps]
 * @returns {Promise<Array<object>>}
 */
async function scanZcodeLogs(start, end, deps = {}) {
  const { strictScan = false, tmpDir, ...rootDeps } = deps
  const startMs = start.getTime()
  const endMs = end.getTime()
  const records = []
  const seen = new Set()

  for (const file of zcodeRoots(rootDeps)) {
    try {
      await fsp.stat(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
      continue
    }

    try {
      const rows = withReadOnlyDb(file, (db) => queryZcodeRecords(db, startMs, endMs), { tmpDir })
      for (const record of rows) {
        if (seen.has(record.messageId)) continue
        seen.add(record.messageId)
        records.push(record)
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
    }
  }

  return records
}

/**
 * 查最早 completed 用量毫秒时间戳
 * @param {object} db
 * @returns {number|null}
 */
function queryEarliestZcodeMs(db) {
  if (!hasTable(db, MODEL_USAGE_TABLE)) return null
  const row = db
    .prepare(
      `SELECT MIN(COALESCE(completed_at, started_at)) AS min_ts
       FROM ${MODEL_USAGE_TABLE}
       WHERE status = 'completed'`
    )
    .get()
  const minTs = Number(row?.min_ts)
  if (row?.min_ts == null || !Number.isFinite(minTs)) return null
  return minTs
}

/**
 * 最早用量的北京日期 'YYYY-MM-DD'，没有就 null
 * @param {{homeDir?: string, env?: object, pathImpl?: object, strictScan?: boolean, tmpDir?: string}} [deps]
 * @returns {Promise<string|null>}
 */
async function findEarliestZcodeDate(deps = {}) {
  const { strictScan = false, tmpDir, ...rootDeps } = deps
  let earliestMs = null

  for (const file of zcodeRoots(rootDeps)) {
    try {
      await fsp.stat(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
      continue
    }

    try {
      const minTs = withReadOnlyDb(file, queryEarliestZcodeMs, { tmpDir })
      if (minTs != null && (earliestMs == null || minTs < earliestMs)) {
        earliestMs = minTs
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
    }
  }

  if (earliestMs == null) return null
  return toBeijingDateKey(new Date(earliestMs))
}

module.exports = {
  zcodeRoots,
  zcodeStatus,
  scanZcodeLogs,
  findEarliestZcodeDate,
}