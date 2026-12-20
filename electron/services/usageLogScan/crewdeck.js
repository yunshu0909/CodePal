/**
 * 用量日志扫描 · Crewdeck 补充来源
 *
 * 负责把 Crewdeck 自己跑的会话日志作为两个补充来源接进共享统计：
 * - crewdeck-dsh：只读 Crewdeck dsh 家目录 sessions，以及真实路径与 ~/.dsh/sessions、
 *   Crewdeck 目录都不同的 $DSH_HOME/sessions
 * - crewdeck-claude：只读 Crewdeck 模型接入 claude-home/projects；与 Claude 主来源或
 *   CodePal background 真实路径相同则不读，避免双算
 *
 * 只读会话日志目录，绝不读/写 Crewdeck 目录里的其他文件或密钥。
 *
 * @module electron/services/usageLogScan/crewdeck
 */
const fs = require('node:fs/promises')
const os = require('node:os')
const {
  effectiveEnv,
  claudeProjectsDir,
  dshDefaultSessionsDir,
  dshHomeSessionsDir,
  crewdeckDshSessionsDir,
  crewdeckClaudeProjectsDir,
  pathKey,
} = require('../../platform/toolPaths')
const { backgroundProjectsDir } = require('../../platform/modelPaths')
const { scanDshLogsInProcess, findEarliestDshDate } = require('./dsh')
const { scanClaudeLogs, findEarliestClaudeDate } = require('./claude')

function optionsOf(deps = {}) {
  return {
    homeDir: deps.homeDir || os.homedir(),
    env: effectiveEnv(deps),
    platform: deps.platform,
  }
}

/** @param {string} dir @param {object} deps @returns {Promise<string>} 真实路径比较键（不存在时退回规范化绝对路径） */
async function realKey(dir, deps = {}) {
  const fsPromises = deps.fsPromises || fs
  const options = { platform: deps.platform || process.platform }
  try {
    return pathKey(await fsPromises.realpath(dir), options)
  } catch {
    return pathKey(dir, options)
  }
}

function isMissingPathError(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
}

/**
 * crewdeck-dsh 实际要读的根目录组。
 * 主来源 ~/.dsh/sessions 已读过的不再读；$DSH_HOME 与它们真实路径相同时跳过。
 * @param {object} deps - 依赖注入
 * @returns {Promise<string[]>}
 */
async function resolveCrewdeckDshRoots(deps = {}) {
  const options = optionsOf(deps)
  const mainRoot = dshDefaultSessionsDir(options)
  const crewRoot = crewdeckDshSessionsDir(options)
  const envRoot = dshHomeSessionsDir(options)
  const roots = []
  const seen = new Set([await realKey(mainRoot, deps)])
  const add = async (root) => {
    if (!root) return
    const key = await realKey(root, deps)
    if (seen.has(key)) return
    seen.add(key)
    roots.push(root)
  }
  await add(crewRoot)
  await add(envRoot)
  return roots
}

/**
 * 判断 Crewdeck dsh 补充来源是否存在。
 * @param {object} deps - 依赖注入
 * @returns {Promise<'present'|'missing'>}
 */
async function crewdeckDshStatus(deps = {}) {
  const roots = await resolveCrewdeckDshRoots(deps)
  const fsPromises = deps.fsPromises || fs
  let present = false
  // 要检查全部根目录：前面的目录可读不能掩盖后面根的 EACCES/权限错误
  for (const root of roots) {
    try {
      const info = await fsPromises.stat(root)
      if (!info.isDirectory()) throw Error('SOURCE_NOT_DIRECTORY')
      present = true
    } catch (error) {
      if (isMissingPathError(error)) continue
      throw error
    }
  }
  return present ? 'present' : 'missing'
}

/** @param {object} deps @returns {(target: string) => Promise<boolean>} 只把 ENOENT/ENOTDIR 当不存在的严格存在检查 */
function strictPathExists(deps = {}) {
  const fsPromises = deps.fsPromises || fs
  const access = typeof fsPromises.access === 'function'
    ? (target) => fsPromises.access(target)
    : (target) => fs.access(target)
  return async (target) => {
    try {
      await access(target)
      return true
    } catch (error) {
      if (isMissingPathError(error)) return false
      throw error
    }
  }
}

/**
 * 扫描 Crewdeck dsh 补充来源。
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<Array<object>>}
 */
async function scanCrewdeckDshLogs(start, end, deps = {}) {
  const roots = await resolveCrewdeckDshRoots(deps)
  if (roots.length === 0) return []
  return scanDshLogsInProcess(start, end, {
    ...deps,
    ...optionsOf(deps),
    dshRoots: roots,
    strictScan: deps.strictScan === true,
    pathExistsFn: strictPathExists(deps),
  })
}

/**
 * 找 Crewdeck dsh 补充来源最早日期。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<string|null>}
 */
async function findEarliestCrewdeckDshDate(deps = {}) {
  const roots = await resolveCrewdeckDshRoots(deps)
  if (roots.length === 0) return null
  let earliest = null
  // 按根分别探测：某个根 EACCES/枚举失败不能丢掉其它根已经探到的最早日
  for (const root of roots) {
    try {
      const value = await findEarliestDshDate(root, { ...deps, platform: deps.platform })
      if (typeof value === 'string' && value && (!earliest || value < earliest)) earliest = value
    } catch {
      // 单个根不可读只跳过该根
    }
  }
  return earliest
}

/**
 * 失败提示用的实际失败根目录（同步判断，供 sourceRootPath 使用）。
 * @param {object} [deps] - 依赖注入
 * @returns {string} 实际失败或存在的根目录，否则退回 Crewdeck 目录
 */
function failingCrewdeckDshRoot(deps = {}) {
  const fsSync = require('node:fs')
  const options = optionsOf(deps)
  const platform = deps.platform || process.platform
  const syncKey = (dir) => {
    try {
      return pathKey(fsSync.realpathSync(dir), { platform })
    } catch {
      return pathKey(dir, { platform })
    }
  }
  const mainRoot = dshDefaultSessionsDir(options)
  const crewRoot = crewdeckDshSessionsDir(options)
  const envRoot = dshHomeSessionsDir(options)
  const roots = []
  const seen = new Set([syncKey(mainRoot)])
  for (const root of [crewRoot, envRoot]) {
    if (!root) continue
    const key = syncKey(root)
    if (seen.has(key)) continue
    seen.add(key)
    roots.push(root)
  }
  if (roots.length === 0) return crewRoot
  let existing = null
  for (const root of roots) {
    try {
      const info = fsSync.statSync(root)
      if (!info.isDirectory()) return root
      if (!existing) existing = root
    } catch (error) {
      if (isMissingPathError(error)) continue
      return root
    }
  }
  return existing || roots[0] || crewRoot
}

/**
 * crewdeck-claude 实际要读的根目录；与 Claude 主来源或 CodePal background 真实路径相同返回 null。
 * @param {object} deps - 依赖注入
 * @returns {Promise<string|null>}
 */
async function resolveCrewdeckClaudeRoot(deps = {}) {
  const options = optionsOf(deps)
  const root = crewdeckClaudeProjectsDir(options)
  const rootKey = await realKey(root, deps)
  const mainKey = await realKey(claudeProjectsDir(options), deps)
  if (rootKey === mainKey) return null
  const backgroundKey = await realKey(backgroundProjectsDir(options), deps)
  if (rootKey === backgroundKey) return null
  return root
}

/**
 * 判断 Crewdeck Claude 补充来源是否存在。
 * @param {object} deps - 依赖注入
 * @returns {Promise<'present'|'missing'>}
 */
async function crewdeckClaudeStatus(deps = {}) {
  const root = await resolveCrewdeckClaudeRoot(deps)
  if (!root) return 'missing'
  const fsPromises = deps.fsPromises || fs
  try {
    const info = await fsPromises.stat(root)
    if (!info.isDirectory()) throw Error('SOURCE_NOT_DIRECTORY')
    return 'present'
  } catch (error) {
    if (isMissingPathError(error)) return 'missing'
    throw error
  }
}

/**
 * 扫描 Crewdeck Claude 补充来源。
 * @param {Date} start - 窗口开始（含）
 * @param {Date} end - 窗口结束（不含）
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<Array<object>>}
 */
async function scanCrewdeckClaudeLogs(start, end, deps = {}) {
  const root = await resolveCrewdeckClaudeRoot(deps)
  if (!root) return []
  return scanClaudeLogs(start, end, {
    ...deps,
    ...optionsOf(deps),
    claudeProjectsDir: root,
    strictScan: deps.strictScan === true,
  })
}

/**
 * 找 Crewdeck Claude 补充来源最早日期。
 * @param {object} [deps] - 依赖注入
 * @returns {Promise<string|null>}
 */
async function findEarliestCrewdeckClaudeDate(deps = {}) {
  const root = await resolveCrewdeckClaudeRoot(deps)
  if (!root) return null
  return findEarliestClaudeDate(root, deps)
}

module.exports = {
  resolveCrewdeckDshRoots,
  failingCrewdeckDshRoot,
  resolveCrewdeckClaudeRoot,
  crewdeckDshStatus,
  scanCrewdeckDshLogs,
  findEarliestCrewdeckDshDate,
  crewdeckClaudeStatus,
  scanCrewdeckClaudeLogs,
  findEarliestCrewdeckClaudeDate,
}
