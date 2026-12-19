/**
 * Read-only key tail hints for subscription channels.
 * Raw keys never leave this module: only the last 4 characters of a trimmed key
 * (and only when the trimmed key is at least 8 characters long) are returned.
 * Failures are skipped silently; no key material is logged, returned, cached,
 * or placed in an error message.
 * @module electron/services/plan/keyHints
 */
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { parse: parseToml } = require('smol-toml')
const {
  effectiveEnv,
  claudeConfigDir,
  codexHome,
} = require('../../platform/toolPaths')

const MAX_BYTES = 1024 * 1024
const MIN_KEY_LENGTH = 8

/** @param {unknown} value @returns {string|null} last 4 chars of a sufficiently long trimmed key */
function keyTail(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length < MIN_KEY_LENGTH) return null
  return trimmed.slice(-4)
}

/**
 * Read a small UTF-8 file; oversized, missing, or unreadable files yield null.
 * @param {string} filePath
 * @param {object} fsImpl
 * @returns {Promise<string|null>}
 */
async function readTextIfSmall(filePath, fsImpl) {
  try {
    const stat = await fsImpl.stat(filePath)
    if (!stat || typeof stat.size !== 'number' || stat.size > MAX_BYTES) return null
    const text = await fsImpl.readFile(filePath, 'utf8')
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

/** @param {string} host @param {string} domain @returns {boolean} */
function hostMatchesDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

/** @param {unknown} baseUrl @returns {string} provider inferred from an Anthropic base URL */
function providerFromBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) return 'anthropic'
  const raw = baseUrl.trim()
  let host
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase()
  } catch {
    return 'anthropic'
  }
  if (!host) return 'anthropic'
  if (hostMatchesDomain(host, 'bigmodel.cn') || hostMatchesDomain(host, 'z.ai')) return 'zhipu'
  if (host.includes('moonshot') || hostMatchesDomain(host, 'kimi.com')) return 'moonshot'
  if (host.includes('minimax')) return 'minimax'
  if (hostMatchesDomain(host, 'deepseek.com')) return 'deepseek'
  if (host.includes('dashscope') || hostMatchesDomain(host, 'aliyuncs.com')) return 'bailian'
  if (hostMatchesDomain(host, 'volces.com')) return 'volcengine'
  if (host.includes('qianfan') || hostMatchesDomain(host, 'baidubce.com')) return 'baiduqianfan'
  return host
}

/** @param {object} env @param {string[]} names @param {string} homeDir @param {string} fallback @param {object} pathImpl */
function resolveDir(env, names, homeDir, fallback, pathImpl) {
  for (const name of names) {
    const value = env?.[name]
    if (typeof value === 'string' && value.trim() && pathImpl.isAbsolute(value.trim())) {
      return value.trim()
    }
  }
  return pathImpl.join(homeDir, fallback)
}

/** @param {object} options @returns {Promise<Array<{harness: string, provider: string, tail: string}>>} */
async function readClaude({ homeDir, env, pathImpl, fsImpl }) {
  const text = await readTextIfSmall(
    pathImpl.join(claudeConfigDir({ homeDir, env }), 'settings.json'),
    fsImpl
  )
  if (!text) return []
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  const envObj = data && typeof data === 'object' ? data.env : null
  if (!envObj || typeof envObj !== 'object' || Array.isArray(envObj)) return []
  let rawKey = envObj.ANTHROPIC_AUTH_TOKEN
  if (typeof rawKey !== 'string' || !rawKey.trim()) rawKey = envObj.ANTHROPIC_API_KEY
  const tail = keyTail(rawKey)
  if (!tail) return []
  return [{
    harness: 'claude',
    provider: providerFromBaseUrl(envObj.ANTHROPIC_BASE_URL),
    tail,
  }]
}

/** @param {object} options @returns {Promise<Array<{harness: string, provider: string, tail: string}>>} */
async function readCodex({ homeDir, env, pathImpl, fsImpl }) {
  const dir = codexHome({ homeDir, env })
  const entries = []
  const configText = await readTextIfSmall(pathImpl.join(dir, 'config.toml'), fsImpl)
  if (configText) {
    try {
      const data = parseToml(configText)
      const providers = data?.model_providers
      if (providers && typeof providers === 'object' && !Array.isArray(providers)) {
        for (const [id, config] of Object.entries(providers)) {
          if (!id || !config || typeof config !== 'object') continue
          const envName = typeof config.env_key === 'string' ? config.env_key.trim() : ''
          if (!envName) continue
          const tail = keyTail(env?.[envName])
          if (tail) entries.push({ harness: 'codex', provider: id, tail })
        }
      }
    } catch {
      // Skip malformed config.toml; still allow auth.json to be read.
    }
  }
  const authText = await readTextIfSmall(pathImpl.join(dir, 'auth.json'), fsImpl)
  if (authText) {
    try {
      const data = JSON.parse(authText)
      const tail = keyTail(data?.OPENAI_API_KEY)
      if (tail) entries.push({ harness: 'codex', provider: 'openai', tail })
    } catch {
      // Skip malformed auth.json.
    }
  }
  return entries
}

/** @param {object} options @returns {Promise<Array<{harness: string, provider: string, tail: string}>>} */
async function readZcode({ homeDir, pathImpl, fsImpl }) {
  const text = await readTextIfSmall(
    pathImpl.join(homeDir, '.zcode', 'v2', 'provider_config.json'),
    fsImpl
  )
  if (!text) return []
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  const rules = data?.config?.providerConfigRules?.providerRules
  if (!Array.isArray(rules)) return []
  const entries = []
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue
    const provider = typeof rule.providerId === 'string' ? rule.providerId.trim() : ''
    if (!provider) continue
    const tail = keyTail(rule.config?.access?.apiKey)
    if (tail) entries.push({ harness: 'zcode', provider, tail })
  }
  return entries
}

/** @param {object} options @returns {Promise<Array<{harness: string, provider: string, tail: string}>>} */
async function readKimi({ homeDir, env, pathImpl, fsImpl }) {
  const dir = resolveDir(env, ['KIMI_CODE_HOME'], homeDir, '.kimi-code', pathImpl)
  const text = await readTextIfSmall(pathImpl.join(dir, 'config.toml'), fsImpl)
  if (!text) return []
  let data
  try {
    data = parseToml(text)
  } catch {
    return []
  }
  const providers = data?.providers
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return []
  const ids = Object.keys(providers)
  if (typeof data.default_provider === 'string') {
    const preferred = data.default_provider
    if (ids.includes(preferred)) {
      ids.splice(ids.indexOf(preferred), 1)
      ids.unshift(preferred)
    }
  }
  for (const id of ids) {
    const config = providers[id]
    if (!config || typeof config !== 'object') continue
    let rawKey = typeof config.api_key === 'string' ? config.api_key : undefined
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      const envName = typeof config.api_key_env === 'string' ? config.api_key_env.trim() : ''
      rawKey = envName ? env?.[envName] : undefined
    }
    const tail = keyTail(rawKey)
    if (tail) return [{ harness: 'kimi', provider: 'moonshot', tail }]
  }
  return []
}

/** @param {string} raw @returns {string|null} */
function parseYamlScalar(raw) {
  const text = raw.trim()
  if (!text || text.startsWith('#')) return null
  const quote = text[0]
  if (quote === '"' || quote === "'") {
    let out = ''
    for (let i = 1; i < text.length; i += 1) {
      const ch = text[i]
      if (quote === '"' && ch === '\\' && i + 1 < text.length) {
        out += text[i + 1]
        i += 1
        continue
      }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          out += "'"
          i += 1
          continue
        }
        break
      }
      out += ch
    }
    return out
  }
  const commentIndex = text.search(/\s+#/)
  return (commentIndex >= 0 ? text.slice(0, commentIndex) : text).trim()
}

/** @param {object} options @returns {Promise<Array<{harness: string, provider: string, tail: string}>>} */
async function readMinimax({ homeDir, env, pathImpl, fsImpl }) {
  const dir = resolveDir(
    env,
    ['MINIMAX_DATA_DIR', 'MAVIS_DATA_DIR'],
    homeDir,
    '.minimax',
    pathImpl
  )
  const text = await readTextIfSmall(pathImpl.join(dir, 'config.yaml'), fsImpl)
  if (!text) return []
  for (const line of text.split(/\r?\n/)) {
    const match = /^(?: {0,2}|\t)(?:api_key|apiKey)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const tail = keyTail(parseYamlScalar(match[1]))
    if (tail) return [{ harness: 'minimax', provider: 'minimax', tail }]
  }
  return []
}

/**
 * Read channel key tails for Claude Code, Codex, ZCode, Kimi Code, MiniMax Code.
 * @param {{homeDir?: string, env?: object, pathImpl?: object, fsImpl?: object}} [options]
 * @returns {Promise<Array<{harness: string, provider: string, tail: string}>>}
 */
async function readKeyHints({
  homeDir = os.homedir(),
  env,
  pathImpl = path,
  fsImpl = fs,
} = {}) {
  const resolvedHome = homeDir || os.homedir()
  const resolvedEnv = effectiveEnv({ homeDir: resolvedHome, env })
  const context = {
    homeDir: resolvedHome,
    env: resolvedEnv,
    pathImpl,
    fsImpl,
  }
  const groups = await Promise.all([
    readClaude(context).catch(() => []),
    readCodex(context).catch(() => []),
    readZcode(context).catch(() => []),
    readKimi(context).catch(() => []),
    readMinimax(context).catch(() => []),
  ])
  const seen = new Set()
  const hints = []
  for (const group of groups) {
    for (const entry of group) {
      const id = `${entry.harness}\u0000${entry.provider}`
      if (seen.has(id)) continue
      seen.add(id)
      hints.push(entry)
    }
  }
  return hints
}

module.exports = { readKeyHints }