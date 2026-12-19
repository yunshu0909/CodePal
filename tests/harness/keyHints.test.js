/* @vitest-environment node */
/**
 * Key tail hint reader tests.
 * All fixtures live under os.tmpdir() with fake keys; no real config files are read.
 * @module tests/harness/keyHints
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const { readKeyHints } = require('../../electron/services/plan/keyHints')

const FAKE = {
  claude: 'sk-test-claude-00000000a1b2',
  codexConfig: 'sk-test-codexcfg-00000000c3d4',
  codexAuth: 'sk-test-codexauth-0000000e5f6',
  zcode: 'sk-test-zcode-0000000000g7h8',
  kimi: 'sk-test-kimi-0000000000i9j0',
  minimax: 'sk-test-minimax-00000000k1l2',
  processEnv: 'sk-test-processenv-000000m3n4',
}

function writeFile(base, ...parts) {
  const content = parts.pop()
  const file = path.join(base, ...parts)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  return file
}

function writeClaude(home, envObj) {
  return writeFile(
    home,
    '.claude',
    'settings.json',
    JSON.stringify({ env: envObj })
  )
}

function writeCodexConfig(home, providersText) {
  return writeFile(home, '.codex', 'config.toml', providersText)
}

function writeCodexAuth(home, apiKey) {
  return writeFile(
    home,
    '.codex',
    'auth.json',
    JSON.stringify({ OPENAI_API_KEY: apiKey })
  )
}

function writeZcode(home, rules) {
  return writeFile(
    home,
    '.zcode',
    'v2',
    'provider_config.json',
    JSON.stringify({
      schemaVersion: 1,
      config: {
        providerConfigRules: { providerRules: rules },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      },
    })
  )
}

function writeKimi(home, apiKey, providerId = 'kimi-code') {
  return writeFile(
    home,
    '.kimi-code',
    'config.toml',
    [
      `default_provider = "${providerId}"`,
      '',
      `[providers.${providerId}]`,
      'type = "kimi"',
      'base_url = "https://api.moonshot.cn/v1"',
      `api_key = "${apiKey}"`,
    ].join('\n')
  )
}

function writeMinimax(home, apiKey, indent = '  ') {
  return writeFile(
    home,
    '.minimax',
    'config.yaml',
    ['minimax_api:', `${indent}apiKey: "${apiKey}"`, `${indent}baseURL: "https://api.minimax.io"`].join('\n')
  )
}

function seedAllFive(home, keys = FAKE) {
  writeClaude(home, {
    ANTHROPIC_AUTH_TOKEN: keys.claude,
    ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
  })
  writeCodexConfig(home, '[model_providers.acme]\nenv_key = "HARNESS_TEST_CODEX_KEY"\n')
  writeCodexAuth(home, keys.codexAuth)
  writeZcode(home, [
    {
      providerId: 'zhipu-personal',
      providerName: 'Zhipu Personal',
      enabled: true,
      config: { access: { type: 'api-key', apiKey: keys.zcode } },
    },
  ])
  writeKimi(home, keys.kimi)
  writeMinimax(home, keys.minimax)
}

describe('readKeyHints', () => {
  it('reads the key tail from each of the five tools', async () => {
    const home = tempDir('keyhints-all-')
    seedAllFive(home)

    const result = await readKeyHints({
      homeDir: home,
      env: { HARNESS_TEST_CODEX_KEY: FAKE.codexConfig },
    })

    expect(result).toHaveLength(6)
    expect(result).toContainEqual({ harness: 'claude', provider: 'zhipu', tail: 'a1b2' })
    expect(result).toContainEqual({ harness: 'codex', provider: 'acme', tail: 'c3d4' })
    expect(result).toContainEqual({ harness: 'codex', provider: 'openai', tail: 'e5f6' })
    expect(result).toContainEqual({ harness: 'zcode', provider: 'zhipu-personal', tail: 'g7h8' })
    expect(result).toContainEqual({ harness: 'kimi', provider: 'moonshot', tail: 'i9j0' })
    expect(result).toContainEqual({ harness: 'minimax', provider: 'minimax', tail: 'k1l2' })
    for (const item of result) expect(item.tail).toHaveLength(4)

    const serialized = JSON.stringify(result)
    for (const key of Object.values(FAKE)) expect(serialized).not.toContain(key)
  })

  it('omits keys shorter than 8 characters after trimming', async () => {
    const home = tempDir('keyhints-short-')
    writeClaude(home, { ANTHROPIC_AUTH_TOKEN: 'short12' })
    writeCodexConfig(home, '[model_providers.tiny]\nenv_key = "HARNESS_TINY_KEY"\n')
    writeCodexAuth(home, '1234567')
    writeZcode(home, [{ providerId: 'tiny', config: { access: { apiKey: '1234567' } } }])
    writeKimi(home, '1234567')
    writeMinimax(home, '1234567')

    const result = await readKeyHints({
      homeDir: home,
      env: { HARNESS_TINY_KEY: '1234567' },
    })
    expect(result).toEqual([])

    const boundary = tempDir('keyhints-boundary-')
    writeFile(boundary, '.codex', 'auth.json', JSON.stringify({ OPENAI_API_KEY: ' 12345678 ' }))
    const boundaryResult = await readKeyHints({ homeDir: boundary, env: {} })
    expect(boundaryResult).toEqual([{ harness: 'codex', provider: 'openai', tail: '5678' }])
  })

  it('skips missing, malformed JSON and malformed TOML files without throwing', async () => {
    const home = tempDir('keyhints-bad-')
    const leaked = 'sk-test-broken-000000007777'
    writeFile(home, '.claude', 'settings.json', `{"env":{"ANTHROPIC_AUTH_TOKEN":"${leaked}"`)
    writeFile(home, '.codex', 'config.toml', 'model_providers = [')
    writeFile(home, '.codex', 'auth.json', `{"OPENAI_API_KEY":"${leaked}"`)
    writeFile(home, '.zcode', 'v2', 'provider_config.json', `{"schemaVersion":1,"config":`)
    writeFile(home, '.kimi-code', 'config.toml', `[providers.foo\napi_key = "${leaked}"`)

    let error
    let result = []
    try {
      result = await readKeyHints({ homeDir: home, env: {} })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeUndefined()
    expect(result).toEqual([])
    expect(JSON.stringify(result)).not.toContain(leaked)

    writeMinimax(home, FAKE.minimax)
    const recovered = await readKeyHints({ homeDir: home, env: {} })
    expect(recovered).toEqual([{ harness: 'minimax', provider: 'minimax', tail: 'k1l2' }])
  })

  it('does not read files over 1 MB', async () => {
    const home = tempDir('keyhints-big-')
    writeClaude(home, {
      ANTHROPIC_AUTH_TOKEN: FAKE.claude,
      pad: 'x'.repeat(1024 * 1024),
    })
    writeCodexAuth(home, FAKE.codexAuth)

    const realFsResult = await readKeyHints({ homeDir: home, env: {} })
    expect(realFsResult).toEqual([{ harness: 'codex', provider: 'openai', tail: 'e5f6' }])

    let readCalls = 0
    const fakeFs = {
      stat: async () => ({ size: 1024 * 1024 + 1 }),
      readFile: async () => {
        readCalls += 1
        throw new Error('oversized file must not be read')
      },
    }
    const fakeResult = await readKeyHints({ homeDir: home, env: {}, fsImpl: fakeFs })
    expect(fakeResult).toEqual([])
    expect(readCalls).toBe(0)
  })

  it('infers the Claude provider from ANTHROPIC_BASE_URL and prefers AUTH_TOKEN', async () => {
    const home = tempDir('keyhints-claude-')
    const cases = [
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude }, 'anthropic'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic' }, 'zhipu'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' }, 'zhipu'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.moonshot.cn/v1' }, 'moonshot'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding' }, 'moonshot'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.minimax.io/v1' }, 'minimax'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' }, 'deepseek'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode' }, 'bailian'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://ark.cn-beijing.volces.com/api/v3' }, 'volcengine'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://qianfan.baidubce.com/v2' }, 'baiduqianfan'],
      [{ ANTHROPIC_AUTH_TOKEN: FAKE.claude, ANTHROPIC_BASE_URL: 'https://api.custom.example.com/v1' }, 'api.custom.example.com'],
    ]

    for (const [envObj, expectedProvider] of cases) {
      writeClaude(home, envObj)
      const result = await readKeyHints({ homeDir: home, env: {} })
      expect(result).toEqual([{ harness: 'claude', provider: expectedProvider, tail: 'a1b2' }])
    }

    writeClaude(home, {
      ANTHROPIC_AUTH_TOKEN: FAKE.claude,
      ANTHROPIC_API_KEY: 'sk-test-fallback-000000009999',
    })
    expect(await readKeyHints({ homeDir: home, env: {} })).toEqual([
      { harness: 'claude', provider: 'anthropic', tail: 'a1b2' },
    ])

    writeClaude(home, { ANTHROPIC_API_KEY: 'sk-test-fallback-000000009999' })
    expect(await readKeyHints({ homeDir: home, env: {} })).toEqual([
      { harness: 'claude', provider: 'anthropic', tail: '9999' },
    ])
  })

  it('reads Codex env_key values from the injected env', async () => {
    const home = tempDir('keyhints-codex-env-')
    writeCodexConfig(
      home,
      [
        '[model_providers.corp]',
        'env_key = "HARNESS_CORP_KEY"',
        '',
        '[model_providers.missing]',
        'env_key = "HARNESS_ABSENT_KEY"',
      ].join('\n')
    )

    const result = await readKeyHints({
      homeDir: home,
      env: { HARNESS_CORP_KEY: FAKE.codexConfig },
    })
    expect(result).toEqual([{ harness: 'codex', provider: 'corp', tail: 'c3d4' }])
  })

  it('supports env directory overrides for Claude, Codex, Kimi and MiniMax', async () => {
    const root = tempDir('keyhints-envdirs-')
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })

    const claudeDir = path.join(root, 'claude-dir')
    writeFile(
      claudeDir,
      'settings.json',
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: FAKE.claude } })
    )
    const codexDir = path.join(root, 'codex-dir')
    writeFile(codexDir, 'config.toml', '[model_providers.corp]\nenv_key = "HARNESS_OVERRIDE_KEY"\n')
    const kimiDir = path.join(root, 'kimi-dir')
    writeFile(
      kimiDir,
      'config.toml',
      `[providers.kimi-code]\napi_key = "${FAKE.kimi}"\n`
    )
    const minimaxDir = path.join(root, 'minimax-dir')
    writeFile(minimaxDir, 'config.yaml', `minimax_api:\n  apiKey: "${FAKE.minimax}"\n`)

    const result = await readKeyHints({
      homeDir: home,
      env: {
        CLAUDE_CONFIG_DIR: claudeDir,
        CODEX_HOME: codexDir,
        KIMI_CODE_HOME: kimiDir,
        MAVIS_DATA_DIR: minimaxDir,
        HARNESS_OVERRIDE_KEY: FAKE.codexConfig,
      },
    })
    expect(result).toEqual([
      { harness: 'claude', provider: 'anthropic', tail: 'a1b2' },
      { harness: 'codex', provider: 'corp', tail: 'c3d4' },
      { harness: 'kimi', provider: 'moonshot', tail: 'i9j0' },
      { harness: 'minimax', provider: 'minimax', tail: 'k1l2' },
    ])
  })

  it('ignores process.env when homeDir is injected and env is omitted', async () => {
    const root = tempDir('keyhints-isolation-')
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    writeCodexConfig(home, '[model_providers.corp]\nenv_key = "HARNESS_PROCESS_ENV_KEY"\n')

    const claudeDir = path.join(root, 'claude-dir')
    writeClaude(claudeDir, { ANTHROPIC_AUTH_TOKEN: FAKE.claude })
    // writeClaude writes under <dir>/.claude; point CLAUDE_CONFIG_DIR at that folder.
    const codexDir = path.join(root, 'codex-dir')
    writeFile(codexDir, 'config.toml', '[model_providers.corp]\nenv_key = "HARNESS_PROCESS_ENV_KEY"\n')
    const kimiDir = path.join(root, 'kimi-dir')
    writeFile(kimiDir, 'config.toml', `[providers.kimi-code]\napi_key = "${FAKE.kimi}"\n`)
    const minimaxDir = path.join(root, 'minimax-dir')
    writeFile(minimaxDir, 'config.yaml', `minimax_api:\n  apiKey: "${FAKE.minimax}"\n`)

    const envNames = [
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME',
      'KIMI_CODE_HOME',
      'MINIMAX_DATA_DIR',
      'MAVIS_DATA_DIR',
      'HARNESS_PROCESS_ENV_KEY',
    ]
    const previous = new Map(envNames.map((name) => [name, process.env[name]]))
    try {
      process.env.CLAUDE_CONFIG_DIR = path.join(claudeDir, '.claude')
      process.env.CODEX_HOME = codexDir
      process.env.KIMI_CODE_HOME = kimiDir
      process.env.MINIMAX_DATA_DIR = minimaxDir
      process.env.MAVIS_DATA_DIR = minimaxDir
      process.env.HARNESS_PROCESS_ENV_KEY = FAKE.processEnv

      const result = await readKeyHints({ homeDir: home })
      expect(result).toEqual([])
      expect(JSON.stringify(result)).not.toContain(FAKE.processEnv)
    } finally {
      for (const name of envNames) {
        const value = previous.get(name)
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  it('returns only one entry per harness and provider', async () => {
    const home = tempDir('keyhints-dedup-')
    writeCodexConfig(home, '[model_providers.openai]\nenv_key = "HARNESS_DEDUP_KEY"\n')
    writeCodexAuth(home, FAKE.codexAuth)

    const result = await readKeyHints({
      homeDir: home,
      env: { HARNESS_DEDUP_KEY: FAKE.codexConfig },
    })
    expect(result).toEqual([{ harness: 'codex', provider: 'openai', tail: 'c3d4' }])
  })

  it('never leaks raw keys in results or thrown errors', async () => {
    const home = tempDir('keyhints-leak-')
    writeClaude(home, { ANTHROPIC_AUTH_TOKEN: FAKE.claude })

    const result = await readKeyHints({ homeDir: home, env: {} })
    expect(JSON.stringify(result)).toContain('a1b2')
    expect(JSON.stringify(result)).not.toContain(FAKE.claude)

    const throwingFs = {
      stat: async () => ({ size: 16 }),
      readFile: async () => {
        throw new Error(`read failed for ${FAKE.claude}`)
      },
    }
    let error
    let failedResult
    try {
      failedResult = await readKeyHints({ homeDir: home, env: {}, fsImpl: throwingFs })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeUndefined()
    expect(failedResult).toEqual([])
    expect(JSON.stringify(failedResult)).not.toContain(FAKE.claude)
  })
})