/**
 * 全来源日志扫描（同进程实现）
 *
 * 负责：
 * - 给共享用量统计和扫描子进程（usageScanWorker）提供同一套来源扫描入口，
 *   保证主进程同进程路径与 utilityProcess 里的结果逐条一致。
 * - 只挑选扫描真正需要的目录覆盖环境变量跨进程传递（不把 API 密钥等无关变量发给子进程）。
 *
 * @module electron/services/usageSourceScan
 */
const os = require('node:os')
const path = require('node:path')
const {
  scanClaudeLogs,
  scanCodexLogs,
  scanDshLogs,
  findEarliestClaudeDate,
  findEarliestCodexDate,
  findEarliestDshDate,
} = require('./usageLogScanService')
const { createBackgroundUsageService } = require('./backgroundUsageService')
const { createExtraSourceAdapters } = require('./usageSources')
const { effectiveEnv, claudeProjectsDir, codexSessionsDir } = require('../platform/toolPaths')

/** 扫描路径解析会读到的环境变量（其余如 API 密钥一律不跨进程传） */
const SCAN_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'DSH_HOME',
  'CODEPAL_MODELS_HOME',
  'KIMI_CODE_HOME',
  'KIMI_SHARE_DIR',
  'MINIMAX_DATA_DIR',
  'MAVIS_DATA_DIR',
  'ZCODE_STORAGE_DIR',
  'ZCODE_HOME',
]

/**
 * 挑出扫描需要的环境变量
 * @param {object} [env] - 原始环境对象
 * @returns {object} 只含路径覆盖变量的新对象
 */
function pickScanEnv(env) {
  const picked = {}
  if (!env || typeof env !== 'object') return picked
  for (const key of SCAN_ENV_KEYS) {
    const value = env[key]
    if (typeof value === 'string' && value) picked[key] = value
  }
  return picked
}

/**
 * 创建全来源同进程扫描器
 *
 * @param {object} [options] - 配置
 * @param {string} [options.homeDir] - 用户主目录
 * @param {object} [options.env] - 环境变量覆盖
 * @param {object} [options.background] - 已注入的后台扫描适配器（传 null 表示禁用）
 * @param {object} [options.extraSources] - 已注入的新来源适配器
 * @returns {{toolEnv: object, background: object|null, extraSources: object, scanSource: Function, primaryScan: Function, earliestOf: Function}}
 */
function createUsageSourceScanner({ homeDir = os.homedir(), env, platform, background, extraSources } = {}) {
  const toolEnv = effectiveEnv({ homeDir, env })
  const backgroundAdapter = background === undefined ? createBackgroundUsageService({ homeDir, env }) : background
  const extraAdapters = extraSources === undefined ? createExtraSourceAdapters({ homeDir, env, platform }) : extraSources
  const primaryScanners = { claude: scanClaudeLogs, codex: scanCodexLogs, dsh: scanDshLogs }

  /**
   * 主来源（Claude / Codex / DSH）扫描
   * @param {string} id - 来源 id
   * @param {Date} start - 窗口开始（含）
   * @param {Date} end - 窗口结束（不含）
   * @param {object} [options] - 扫描选项
   * @returns {Promise<Array<object>>}
   */
  function primaryScan(id, start, end, options = {}) {
    const scanFn = primaryScanners[id]
    if (typeof scanFn !== 'function') throw Error('INVALID_SOURCE')
    return scanFn(start, end, {
      ...options,
      homeDir,
      env: toolEnv,
      ...(platform ? { platform } : {}),
      strictScan: true,
      pathExistsFn: async () => true,
    })
  }

  /**
   * 任一来源扫描（含 codepal 后台与 agy / zcode / kimi / minimax）
   * @param {string} id - 来源 id
   * @param {Date} start - 窗口开始（含）
   * @param {Date} end - 窗口结束（不含）
   * @param {object} [options] - 扫描选项
   * @returns {Promise<Array<object>>}
   */
  function scanSource(id, start, end, options = {}) {
    if (id === 'codepal') {
      if (!backgroundAdapter) throw Error('INVALID_SOURCE')
      return backgroundAdapter.scan(start, end, options)
    }
    if (extraAdapters && Object.prototype.hasOwnProperty.call(extraAdapters, id)) {
      return extraAdapters[id].scan(start, end, options)
    }
    return primaryScan(id, start, end, options)
  }

  const primaryEarliest = {
    claude: () => findEarliestClaudeDate(claudeProjectsDir({ homeDir, env: toolEnv })),
    codex: () => findEarliestCodexDate(codexSessionsDir({ homeDir, env: toolEnv })),
    dsh: () => findEarliestDshDate(path.join(homeDir, '.dsh', 'sessions')),
  }

  /**
   * 一个来源最早有记录的那天。主来源读不了当没有；补充来源读不了照抛，调用方下次再找
   * @param {string} id - 来源 id
   * @returns {Promise<string|null>} YYYY-MM-DD；没有记录为 null
   */
  async function earliestOf(id) {
    if (id === 'codepal') return backgroundAdapter ? backgroundAdapter.earliest() : null
    if (extraAdapters && Object.prototype.hasOwnProperty.call(extraAdapters, id)) return extraAdapters[id].earliest()
    const find = primaryEarliest[id]
    if (typeof find !== 'function') throw Error('INVALID_SOURCE')
    return find().catch(() => null)
  }

  return {
    toolEnv,
    background: backgroundAdapter,
    extraSources: extraAdapters,
    primaryScan,
    scanSource,
    earliestOf,
  }
}

module.exports = { SCAN_ENV_KEYS, pickScanEnv, createUsageSourceScanner }