/**
 * 每个用量来源的目录：判断来源在不在、读失败时告诉用户是哪个目录
 * @module services/usageSourceRoots
 */
const path = require('node:path')
const { agyRoots } = require('./usageLogScan/agy')
const { zcodeRoots } = require('./usageLogScan/zcode')
const { kimiRoots } = require('./usageLogScan/kimi')
const { minimaxRoots } = require('./usageLogScan/minimax')
const { failingCrewdeckDshRoot } = require('./usageLogScan/crewdeck')
const { backgroundProjectsDir } = require('../platform/modelPaths')
const { claudeProjectsDir, codexSessionsDir, crewdeckClaudeProjectsDir } = require('../platform/toolPaths')

const sourcePath = (home, id, env) =>
  id === 'claude'
    ? claudeProjectsDir({ homeDir: home, env })
    : id === 'codex'
      ? codexSessionsDir({ homeDir: home, env })
      : path.join(home, '.dsh', 'sessions')

/** One place for every source's root directory, used for failure reasons and home shortening. */
function sourceRootPath(id, { homeDir, env, platform }) {
  const options = { homeDir, env, platform }
  switch (id) {
    case 'claude': return claudeProjectsDir(options)
    case 'codex': return codexSessionsDir(options)
    case 'dsh': return path.join(homeDir, '.dsh', 'sessions')
    case 'crewdeck-dsh': return failingCrewdeckDshRoot(options)
    case 'crewdeck-claude': return crewdeckClaudeProjectsDir(options)
    case 'agy': return agyRoots(options)[0]
    case 'zcode': return zcodeRoots(options)[0]
    case 'kimi': return kimiRoots(options)[0]
    case 'minimax': return minimaxRoots(options)[0]
    case 'codepal': return backgroundProjectsDir(options)
    default: return path.join(homeDir, '.' + id)
  }
}

/** Replace the home prefix with ~ for short, private failure paths. */
function tildePath(root, homeDir) {
  if (typeof root !== 'string' || !root) return root
  const relative = path.relative(path.resolve(homeDir), path.resolve(root))
  if (relative === '') return '~'
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) return '~/' + relative.split(path.sep).join('/')
  return root
}

module.exports = { sourcePath, sourceRootPath, tildePath }
