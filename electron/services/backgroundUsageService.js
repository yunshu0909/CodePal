/**
 * Read-only usage adapter for CodePal's isolated Claude CLI logs.
 * - Reuse Claude parsing/window caches and keep primary-root message IDs authoritative.
 * - Missing roots are empty; unreadable roots/files fail the shared day snapshot.
 * @module services/backgroundUsageService
 */
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { backgroundProjectsDir } = require('../platform/modelPaths')
const { claudeProjectsDir, effectiveEnv } = require('../platform/toolPaths')
const { scanClaudeLogs, findEarliestClaudeDate } = require('./usageLogScan/claude')
const { createLogScanWindowContext } = require('../logScanner')

/** @param {string} root Trusted source root. @returns {Promise<string|null>} Canonical directory, or missing. */
async function realDirectory(root) {
  try {
    const info = await fs.stat(root)
    if (!info.isDirectory()) throw Error('SOURCE_NOT_DIRECTORY')
    return await fs.realpath(root)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/** @param {string} root Source directory. @returns {Promise<string[]>} Files; enumeration failures propagate. */
async function listStrict(root) {
  const files = []
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name)
    if (entry.isDirectory()) {
      for (const nested of await listStrict(file)) files.push(nested)
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(file)
  }
  return files
}

/** @param {object} options Trusted overrides for isolated tests. @returns {object} Shared-statistics source adapter. */
function createBackgroundUsageService({ homeDir = os.homedir(), env: givenEnv } = {}) {
  const env = effectiveEnv({ homeDir, env: givenEnv })
  const root = backgroundProjectsDir({ homeDir, env })
  // 和主扫描用同一个有效目录；CLAUDE_CONFIG_DIR 指到后台隔离目录时两边相同，下面按相同处理，不重复计
  const primaryRoot = claudeProjectsDir({ homeDir, env })
  async function roots() {
    const background = await realDirectory(root)
    if (!background) return { background: null, primary: null }
    const primary = await realDirectory(primaryRoot)
    // CLAUDE_CONFIG_DIR 指到后台隔离目录时两边是同一目录：只按后台身份算一次，主来源那边当没有（Astra 1-5）
    return { background, primary: background === primary ? null : primary, same: background === primary }
  }
  return {
    async status() {
      return (await roots()).background ? 'present' : 'missing'
    },
    /** @returns {Promise<boolean>} Claude 主目录就是后台目录（主来源要当没有，免得算两次） */
    async coversPrimary() {
      return (await roots()).same === true
    },
    async scan(start, end, options = {}) {
      const { background, primary } = await roots()
      if (!background) return []
      const deps = {
        homeDir,
        windowContext: options.windowContext || createLogScanWindowContext(start),
        strictScan: true,
        pathExistsFn: async () => true,
        onUnfinished: options.onUnfinished,
      }
      const records = await scanClaudeLogs(start, end, { ...deps, claudeProjectsDir: background })
      if (!primary || !records.some(record => record.messageId)) return records
      const ordinary = await scanClaudeLogs(start, end, { ...deps, claudeProjectsDir: primary })
      const seen = new Set(ordinary.map(record => record.messageId).filter(Boolean))
      return records.filter(record => !record.messageId || !seen.has(record.messageId))
    },
    async earliest() {
      const { background } = await roots()
      if (!background) return null
      return findEarliestClaudeDate(background, { listJsonlFilesRecursiveFn: listStrict })
    },
  }
}

module.exports = { createBackgroundUsageService }
