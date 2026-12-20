/**
 * Claude Code / Codex 的有效数据目录（Mac、Windows 通用）。
 * - 尊重 CLAUDE_CONFIG_DIR、CODEX_HOME（必须是绝对路径，否则按默认目录）。
 * - 状态检查、最早日探测、逐日扫描、后台去重都从这里取目录，保证几处一致（3.0.0 计划第 10 节第 8 条）。
 * - 测试注入了别的 homeDir 却没给 env 时不读本进程的环境变量，免得读到真机目录。
 * @module platform/toolPaths
 */
const os = require('node:os')
const path = require('node:path')

/** @param {{homeDir?: string, env?: object}} options @returns {object} 用来读目录变量的环境 */
function effectiveEnv({ homeDir, env } = {}) {
  if (env) return env
  return !homeDir || homeDir === os.homedir() ? process.env : {}
}

/** @param {object} env @param {string} name @returns {string|null} 绝对路径形式的变量值 */
function absoluteVar(env, name) {
  const value = env?.[name]
  return typeof value === 'string' && value.trim() && path.isAbsolute(value.trim()) ? value.trim() : null
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string} Claude Code 配置目录 */
function claudeConfigDir(options = {}) {
  return absoluteVar(effectiveEnv(options), 'CLAUDE_CONFIG_DIR') || path.join(options.homeDir || os.homedir(), '.claude')
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string} Claude Code 会话日志目录 */
function claudeProjectsDir(options = {}) {
  return path.join(claudeConfigDir(options), 'projects')
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string} Codex 主目录 */
function codexHome(options = {}) {
  return absoluteVar(effectiveEnv(options), 'CODEX_HOME') || path.join(options.homeDir || os.homedir(), '.codex')
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string} Codex 会话日志目录 */
function codexSessionsDir(options = {}) {
  return path.join(codexHome(options), 'sessions')
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string} 默认 ~/.dsh/sessions */
function dshDefaultSessionsDir(options = {}) {
  return path.join(options.homeDir || os.homedir(), '.dsh', 'sessions')
}

/** @param {{homeDir?: string, env?: object}} [options] @returns {string|null} $DSH_HOME/sessions（仅绝对路径变量） */
function dshHomeSessionsDir(options = {}) {
  const dshHome = absoluteVar(effectiveEnv(options), 'DSH_HOME')
  return dshHome ? path.join(dshHome, 'sessions') : null
}

/** @param {{homeDir?: string, env?: object, platform?: string}} options @returns {boolean} 是否 Windows */
function isWindows(options = {}) {
  return (options.platform || process.platform) === 'win32'
}

/** @param {{homeDir?: string, env?: object, platform?: string}} options @returns {string} Crewdeck 配置根目录 */
function crewdeckHome(options = {}) {
  const home = options.homeDir || os.homedir()
  if (isWindows(options)) {
    const rawAppData = effectiveEnv(options)?.APPDATA
    const appData = typeof rawAppData === 'string' && rawAppData.trim() && path.isAbsolute(rawAppData.trim())
      ? rawAppData.trim()
      : path.join(home, 'AppData', 'Roaming')
    return path.join(appData, 'Crewdeck')
  }
  return path.join(home, 'Library', 'Application Support', 'Crewdeck')
}

/** @param {{homeDir?: string, env?: object, platform?: string}} options @returns {string} Crewdeck dsh 会话根目录 */
function crewdeckDshSessionsDir(options = {}) {
  return path.join(crewdeckHome(options), 'dsh', 'home', 'sessions')
}

/** @param {{homeDir?: string, env?: object, platform?: string}} options @returns {string} Crewdeck 模型接入 Claude 项目日志根目录 */
function crewdeckClaudeProjectsDir(options = {}) {
  return path.join(crewdeckHome(options), '模型接入', 'claude-home', 'projects')
}

/** @param {string} value @param {{platform?: string}} [options] @returns {string} 路径比较键（Windows 大小写不敏感） */
function pathKey(value, options = {}) {
  const resolved = path.resolve(String(value || ''))
  return isWindows(options) ? resolved.toLowerCase() : resolved
}

module.exports = {
  effectiveEnv,
  claudeConfigDir,
  claudeProjectsDir,
  codexHome,
  codexSessionsDir,
  dshDefaultSessionsDir,
  dshHomeSessionsDir,
  crewdeckHome,
  crewdeckDshSessionsDir,
  crewdeckClaudeProjectsDir,
  pathKey,
}
