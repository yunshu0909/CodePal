/**
 * 用量日志扫描 · MiniMax Code（npm @minimax-ai/code，命令 mcode）
 *
 * 负责：读取本机 MiniMax Code 的 SQLite 用量库（只读）：
 * 状态检查、窗口扫描、最早用量日期探测。
 *
 * 格式与口径依据（/tmp/tg-research/minimax/package，2026-12-19 只读核对源码，未运行/安装包）：
 * - 数据根：env.MINIMAX_DATA_DIR 或 env.MAVIS_DATA_DIR 或 <home>/.minimax。
 * - 库文件：源码 Ts(dataDir).db = <根>/v2/sqlite/runtime-state.sqlite；
 *   token usage store（LXe）通过 Fa(dataDir) -> P1 -> oDd(dataDir) -> Ts(dataDir).db
 *   打开的也是 runtime-state.sqlite（源码里另有 usage-state.sqlite 路径常量，但 token 表
 *   不在那里建/读）。表结构 local_runtime_token_usage 在 runtime-state.sqlite 的迁移里创建。
 * - ts 单位：毫秒。源码按 `strftime('%Y-%m-%d', ts / 1000, 'unixepoch')` 分组按天、
 *   按 `CAST(ts / 86400000 AS INTEGER)` 建日索引；写入时 `ts: erl(t) ?? nowMs()`，
 *   erl 取消息 timestamp（毫秒）。
 * - input 是否含缓存：不含。源码 provider 解析时 OpenAI 兼容路径把
 *   `prompt_tokens - cached_tokens - cache_write_tokens` 存为 usage.input；
 *   Anthropic 路径直接取 input_tokens（Anthropic 口径本身不含缓存读/写）；
 *   usage 汇总按 `totalTokens = input + output + cacheRead + cacheWrite` 计算，
 *   changelog 也提到修过「缓存 token 重复计算」。表里 input_tokens 已是不含缓存的输入，
 *   直接使用，不再减 cache_read/cache_write。
 * - 本机没装 MiniMax Code，无真样本；以上结论来自源码核对，单测用假库数值钉死。
 *
 * @module electron/services/usageLogScan/minimax
 */
const fsp = require('fs/promises')
const path = require('path')
const os = require('os')
const { toBeijingDateKey, toSafeInt } = require('./common')
const { withReadOnlyDb, presenceOf } = require('./sqliteRead')

const TOKEN_USAGE_TABLE = 'local_runtime_token_usage'
const RUNTIME_STATE_DB = 'runtime-state.sqlite'

/**
 * MiniMax 数据根
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [options]
 * @returns {string}
 */
function minimaxDataRoot({ homeDir = os.homedir(), env = process.env, pathImpl = path } = {}) {
  const envRoot = [env?.MINIMAX_DATA_DIR, env?.MAVIS_DATA_DIR].find(
    (value) => typeof value === 'string' && value.length > 0
  )
  return envRoot || pathImpl.join(homeDir, '.minimax')
}

/**
 * MiniMax 库文件路径（绝对路径）
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [options]
 * @returns {string[]}
 */
function minimaxRoots(options = {}) {
  const pathImpl = options.pathImpl || path
  const root = minimaxDataRoot(options)
  return [pathImpl.join(root, 'v2', 'sqlite', RUNTIME_STATE_DB)]
}

/**
 * 判断 MiniMax 用量库是否存在
 * @param {{homeDir?: string, env?: object, pathImpl?: object}} [deps]
 * @returns {Promise<'present'|'missing'>}
 */
async function minimaxStatus(deps = {}) {
  return presenceOf(minimaxRoots(deps))
}

/**
 * 取路径中的文件名（兼容 Windows/POSIX 分隔符）
 * @param {string} file
 * @returns {string}
 */
function baseNameOf(file) {
  return String(file).split(/[\\/]/).pop() || ''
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
 * 查询窗口内用量并换算成统一记录
 * @param {object} db
 * @param {string} file
 * @param {number} startMs
 * @param {number} endMs
 * @returns {Array<object>}
 */
function queryMinimaxRecords(db, file, startMs, endMs) {
  if (!hasTable(db, TOKEN_USAGE_TABLE)) return []
  const rows = db
    .prepare(
      `SELECT id,
              session_id,
              model,
              ts,
              input_tokens,
              output_tokens,
              cache_read_tokens,
              cache_write_tokens
       FROM ${TOKEN_USAGE_TABLE}
       WHERE ts >= ?
         AND ts < ?
       ORDER BY ts ASC, id ASC`
    )
    .all(startMs, endMs)

  const dbName = baseNameOf(file)
  const records = []
  const seen = new Set()
  for (const row of rows) {
    const ts = Number(row.ts)
    if (!Number.isFinite(ts)) continue
    const messageId = `minimax:${dbName}:${row.id}`
    if (seen.has(messageId)) continue
    seen.add(messageId)

    const model = row.model == null ? '' : String(row.model)
    records.push({
      timestamp: new Date(ts).toISOString(),
      model: model.length > 0 ? model : 'MiniMax',
      provider: 'minimax',
      // 源码核对：MiniMax 的 input_tokens 已不含缓存读/写，原样使用
      input: toSafeInt(row.input_tokens),
      output: toSafeInt(row.output_tokens),
      cacheRead: toSafeInt(row.cache_read_tokens),
      cacheCreate: toSafeInt(row.cache_write_tokens),
      sessionId: row.session_id == null ? null : String(row.session_id),
      messageId,
      project: null,
    })
  }
  return records
}

/**
 * 扫描 MiniMax 用量库，只返回 [start, end) 内的记录
 * @param {Date} start
 * @param {Date} end
 * @param {{homeDir?: string, env?: object, pathImpl?: object, strictScan?: boolean, tmpDir?: string}} [deps]
 * @returns {Promise<Array<object>>}
 */
async function scanMinimaxLogs(start, end, deps = {}) {
  const { strictScan = false, tmpDir, ...rootDeps } = deps
  const startMs = start.getTime()
  const endMs = end.getTime()
  const records = []
  const seen = new Set()

  for (const file of minimaxRoots(rootDeps)) {
    try {
      await fsp.stat(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
      continue
    }

    try {
      const rows = withReadOnlyDb(
        file,
        (db) => queryMinimaxRecords(db, file, startMs, endMs),
        { tmpDir }
      )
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
 * 查最早用量毫秒时间戳
 * @param {object} db
 * @returns {number|null}
 */
function queryEarliestMinimaxMs(db) {
  if (!hasTable(db, TOKEN_USAGE_TABLE)) return null
  const row = db.prepare(`SELECT MIN(ts) AS min_ts FROM ${TOKEN_USAGE_TABLE}`).get()
  const minTs = Number(row?.min_ts)
  if (row?.min_ts == null || !Number.isFinite(minTs)) return null
  return minTs
}

/**
 * 最早用量的北京日期 'YYYY-MM-DD'，没有就 null
 * @param {{homeDir?: string, env?: object, pathImpl?: object, strictScan?: boolean, tmpDir?: string}} [deps]
 * @returns {Promise<string|null>}
 */
async function findEarliestMinimaxDate(deps = {}) {
  const { strictScan = false, tmpDir, ...rootDeps } = deps
  let earliestMs = null

  for (const file of minimaxRoots(rootDeps)) {
    try {
      await fsp.stat(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      if (strictScan) throw error
      continue
    }

    try {
      const minTs = withReadOnlyDb(file, queryEarliestMinimaxMs, { tmpDir })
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
  minimaxRoots,
  minimaxStatus,
  scanMinimaxLogs,
  findEarliestMinimaxDate,
}