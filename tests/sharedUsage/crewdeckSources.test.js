/* @vitest-environment node */
/**
 * Crewdeck 会话日志作为两个补充来源（crewdeck-dsh / crewdeck-claude）接入：
 * - 主来源 dsh/claude 保持 3.0.2 原口径，旧缓存不迁移、不合并
 * - 补充来源走现有懒补机制，对外显示并入 DeepSeek Harness / Claude Code
 * - 真实路径相同的目录不重复读；同一 session id 读完后取总量大的
 * - 失败按来源标记，映射成 dsh/claude 并给出 Crewdeck 实际失败路径，可重试恢复
 *
 * 全部在 /tmp 假 HOME 中运行，绝不读真实用户目录。
 * @module tests/sharedUsage/crewdeckSources
 */
import { expect, it, vi, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  createSharedUsageStatistics,
  SCHEMA,
  SEMANTICS,
} = require('../../electron/services/sharedUsageStatistics')

const FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']
const sum = (records) => records.reduce((total, record) => total + FIELDS.reduce((s, f) => s + (record[f] || 0), 0), 0)

function crewdeckDshRoot(home) {
  return path.join(home, 'Library', 'Application Support', 'Crewdeck', 'dsh', 'home', 'sessions')
}
function crewdeckClaudeRoot(home) {
  return path.join(home, 'Library', 'Application Support', 'Crewdeck', '模型接入', 'claude-home', 'projects')
}

function writeDshLog(sessionsRoot, { folder, id, input, timeMs = Date.parse('2026-12-17T10:00:00+08:00'), model = 'deepseek-v4-flash' }) {
  const dir = path.join(sessionsRoot, '--Users-u-proj--', folder)
  fs.mkdirSync(dir, { recursive: true })
  const raw = [
    JSON.stringify({ type: 'session', version: 3, id, cwd: '/Users/u/Documents/proj-a', createdAt: timeMs }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 2,
      time: timeMs,
      data: {
        turn: 1,
        step: 1,
        message: { role: 'assistant', source: { provider: 'deepseek-official', model } },
        usage: { inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'session.v3.jsonl.zstd'), zstdCompressSync(Buffer.from(raw)))
}

function writeClaudeLog(projectsRoot, { folder = '-Users-u-proj', file = 'session.jsonl', entries }) {
  const dir = path.join(projectsRoot, folder)
  fs.mkdirSync(dir, { recursive: true })
  const lines = entries.map(({ timestamp = '2026-12-17T02:00:00.000Z', id, input, model = 'claude-opus-5', cwd = '/Users/u/Documents/proj-a' }) =>
    JSON.stringify({
      timestamp,
      cwd,
      message: { id, model, usage: { input_tokens: input, output_tokens: 0 } },
    })
  )
  fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n')
}

function sourcePartition(day, input, model, provider) {
  return {
    status: 'ready',
    cutoff: `${day}T16:00:00.000Z`,
    complete: true,
    records: [
      {
        timestamp: `${day}T03:00:00.000Z`,
        model,
        project: 'proj-a',
        ...(provider ? { provider } : {}),
        input,
        output: 0,
        cacheRead: 0,
        cacheCreate: 0,
      },
    ],
  }
}

function oldDayEntry(day, { claude = 10, codex = 20, dsh = 100, agy = 30 } = {}) {
  return {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    date: day,
    cutoff: `${day}T16:00:00.000Z`,
    revision: 1,
    sources: {
      claude: sourcePartition(day, claude, 'claude-opus-5'),
      codex: sourcePartition(day, codex, 'gpt-6-astra', 'openai'),
      dsh: sourcePartition(day, dsh, 'deepseek-v4-flash'),
      codepal: sourcePartition(day, 1, 'claude-opus-5'),
      agy: sourcePartition(day, agy, 'gemini-helium', 'google'),
      zcode: sourcePartition(day, 2, 'glm-5', 'zhipu'),
      kimi: sourcePartition(day, 3, 'kimi-k2', 'moonshot'),
      minimax: sourcePartition(day, 4, 'minimax-m2', 'minimax'),
    },
  }
}

function memoryStorage(entries) {
  return {
    read: async (key) => structuredClone(entries.get(key) || null),
    write: async (key, value) => entries.set(key, structuredClone(value)),
    list: async () => [...entries.keys()].filter((key) => /^(\d{4}-\d{2}-\d{2}|metadata)$/.test(key)),
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it('Claude 主来源与 Crewdeck claude 目录都有数据：日历并成 Claude Code，订阅卡 getPlanTokens 也包含', async () => {
  const home = tempDir('crewdeck-claude-sum-')
  writeClaudeLog(path.join(home, '.claude', 'projects'), {
    entries: [{ id: 'msg-old', input: 10 }],
  })
  writeClaudeLog(crewdeckClaudeRoot(home), {
    entries: [{ id: 'msg-crew', input: 5 }],
  })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: {},
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  expect(calendar.days['2026-12-17'].sources.claude.total).toBe(15)
  expect(calendar.days['2026-12-17'].total).toBe(15)

  const range = await service.getRangeRecords('2026-12-17', '2026-12-18')
  expect(sum(range.records.filter((record) => record.source === 'claude'))).toBe(15)

  const plan = await service.getPlanTokens('claude', { start: '2026-12-17', end: '2026-12-18' })
  expect(plan.records.filter((record) => record.source === 'claude')).toHaveLength(2)
  expect(sum(plan.records)).toBe(15)
})

it('Crewdeck dsh 目录有会话：日历 DeepSeek Harness = 两边之和，订阅归属记录里也包含它', async () => {
  const home = tempDir('crewdeck-dsh-sum-')
  const now = new Date('2026-12-18T04:00:00.000Z')
  writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 100 })
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-crew', id: 'crew', input: 40 })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: {},
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => now,
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  const day = calendar.days['2026-12-17']
  expect(day.sources.dsh.total).toBe(140)
  expect(day.total).toBe(140)

  const range = await service.getRangeRecords('2026-12-17', '2026-12-18')
  const dshRecords = range.records.filter((record) => record.source === 'dsh')
  expect(sum(dshRecords)).toBe(140)
  expect(range.failedSources).toEqual([])
})

it('旧日缓存只有主来源 dsh：懒补 crewdeck-dsh 后变成两边之和，旧主来源与其它分区原样', async () => {
  const home = tempDir('crewdeck-dsh-legacy-')
  const now = new Date('2026-12-18T04:00:00.000Z')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-crew', id: 'crew', input: 40, timeMs })

  const entries = new Map()
  entries.set('metadata', {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision: 1,
    dataCutoff: '2026-12-18T00:00:00.000Z',
    lastRunAt: '2026-12-18T00:00:00.000Z',
    earliestDate: '2026-12-16',
    discovered: true,
    openDays: [],
    backgroundVersion: 1,
    sourcesVersion: 2,
  })
  entries.set('2026-12-16', oldDayEntry('2026-12-16', { claude: 11, codex: 21, dsh: 50, agy: 31 }))
  entries.set('2026-12-17', oldDayEntry('2026-12-17', { claude: 12, codex: 22, dsh: 100, agy: 32 }))

  const service = createSharedUsageStatistics({
    homeDir: home,
    env: {},
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => now,
    legacyReadFn: async () => null,
  })

  await service.ensureRange('2026-12-16', '2026-12-18')

  const day17 = entries.get('2026-12-17')
  // 旧 dsh 分区（~/.dsh 日志已清理）原样保留，新目录记录进 crewdeck-dsh 补充分区
  expect(sum(day17.sources.dsh.records)).toBe(100)
  expect(day17.sources.dsh).toEqual(oldDayEntry('2026-12-17', { claude: 12, codex: 22, dsh: 100, agy: 32 }).sources.dsh)
  expect(day17.sources['crewdeck-dsh'].status).toBe('ready')
  expect(sum(day17.sources['crewdeck-dsh'].records)).toBe(40)
  // 其它来源分区原样不动
  expect(day17.sources.claude).toEqual(oldDayEntry('2026-12-17', { claude: 12, codex: 22, dsh: 100, agy: 32 }).sources.claude)
  expect(day17.sources.codex).toEqual(oldDayEntry('2026-12-17', { claude: 12, codex: 22, dsh: 100, agy: 32 }).sources.codex)
  expect(day17.sources.agy).toEqual(oldDayEntry('2026-12-17', { claude: 12, codex: 22, dsh: 100, agy: 32 }).sources.agy)

  // 旧日志已清理且没有新目录文件的天，dsh 原值保留
  const day16 = entries.get('2026-12-16')
  expect(sum(day16.sources.dsh.records)).toBe(50)

  const calendar = await service.getCalendar({ month: '2026-12' })
  expect(calendar.days['2026-12-17'].sources.dsh.total).toBe(140)
  expect(calendar.days['2026-12-16'].sources.dsh.total).toBe(50)

  // 日缓存不写 rootsVersion，旧缓存不迁移
  expect(day17).not.toHaveProperty('rootsVersion')
  expect(entries.get('metadata')).not.toHaveProperty('rootsVersion')
})

it('crewdeck-dsh 读失败：当天只算主来源并标出 Crewdeck 失败路径，修复后重试恢复', async () => {
  const home = tempDir('crewdeck-dsh-fail-')
  const now = new Date('2026-12-18T04:00:00.000Z')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 100, timeMs })

  // Crewdeck 目录里放一份读不出的坏日志
  const badDir = path.join(crewdeckDshRoot(home), '--Users-u-proj--', 'session-bad')
  fs.mkdirSync(badDir, { recursive: true })
  const badFile = path.join(badDir, 'session.v3.jsonl.zstd')
  fs.writeFileSync(badFile, zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: 'bad' }))))
  fs.chmodSync(badFile, 0o000)

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: {},
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => now,
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  const day = calendar.days['2026-12-17']
  expect(day.status).toBe('ready')
  expect(day.sources.dsh.total).toBe(100)
  expect(day.failedSources).toEqual([
    { id: 'dsh', code: 'DSH_LOG_FILES_UNREADABLE', path: '~/Library/Application Support/Crewdeck/dsh/home/sessions' },
  ])

  // 修复日志后重试恢复
  fs.chmodSync(badFile, 0o600)
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-bad', id: 'crew', input: 40, timeMs })
  const retried = await service.getCalendar({ month: '2026-12', retryDate: '2026-12-17' })
  expect(retried.days['2026-12-17'].sources.dsh.total).toBe(140)
  expect(retried.days['2026-12-17'].failedSources).toEqual([])
})

it('Crewdeck claude 目录与 Claude 主来源真实路径相同：不重复算', async () => {
  const home = tempDir('crewdeck-claude-same-main-')
  const sharedClaudeConfig = tempDir('crewdeck-claude-shared-')
  const sharedProjects = path.join(sharedClaudeConfig, 'projects')
  writeClaudeLog(sharedProjects, { entries: [{ id: 'msg-shared', input: 50 }] })
  const crewProjects = crewdeckClaudeRoot(home)
  fs.mkdirSync(path.dirname(crewProjects), { recursive: true })
  fs.symlinkSync(sharedProjects, crewProjects, 'dir')

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { CLAUDE_CONFIG_DIR: sharedClaudeConfig },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  const day = calendar.days['2026-12-17']
  expect(day.sources.claude.total).toBe(50)
  expect(day.total).toBe(50)
})

it('CLAUDE_CONFIG_DIR 与 CodePal background 重合且 Crewdeck claude 目录另有数据：不把后台算进 claude 也不双算', async () => {
  const home = tempDir('crewdeck-claude-covers-')
  const modelsHome = tempDir('crewdeck-claude-models-')
  const backgroundConfig = path.join(modelsHome, 'claude-home')
  const backgroundProjects = path.join(backgroundConfig, 'projects')
  writeClaudeLog(backgroundProjects, { entries: [{ id: 'msg-bg', input: 100 }] })
  writeClaudeLog(crewdeckClaudeRoot(home), { entries: [{ id: 'msg-crew', input: 20 }] })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { CODEPAL_MODELS_HOME: modelsHome, CLAUDE_CONFIG_DIR: backgroundConfig },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  const day = calendar.days['2026-12-17']
  // 后台 100 归 codepal，Crewdeck 的 20 归 claude；合计 120，不是 220
  expect(day.total).toBe(120)
  expect(day.sources.claude?.total ?? 0).toBe(20)
  expect(day.sources.codepal?.total ?? 0).toBe(100)

  const range = await service.getRangeRecords('2026-12-17', '2026-12-18')
  expect(range.records.filter((record) => record.source === 'claude')).toHaveLength(1)
  expect(sum(range.records.filter((record) => record.source === 'claude'))).toBe(20)
})

it('CODEPAL_MODELS_HOME 指向 Crewdeck 模型接入：background 与 crewdeck-claude 同目录只读一次', async () => {
  const home = tempDir('crewdeck-claude-same-bg-')
  const crewHome = path.join(home, 'Library', 'Application Support', 'Crewdeck')
  const modelsHome = path.join(crewHome, '模型接入')
  writeClaudeLog(crewdeckClaudeRoot(home), { entries: [{ id: 'msg-same', input: 60 }] })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { CODEPAL_MODELS_HOME: modelsHome },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  const day = calendar.days['2026-12-17']
  expect(day.total).toBe(60)
  expect(day.sources.codepal?.total ?? 0).toBe(60)
  expect(day.sources.claude?.total ?? 0).toBe(0)
})

it('$DSH_HOME 与 Crewdeck 目录出现同一 session id：只算一次并取总量大的那份', async () => {
  const home = tempDir('crewdeck-dsh-dup-home-')
  const dshHome = tempDir('crewdeck-dsh-dup-env-')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-dup-crew', id: 'session-dup', input: 40, timeMs })
  writeDshLog(path.join(dshHome, 'sessions'), { folder: 'session-dup-env', id: 'session-dup', input: 200, timeMs })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { DSH_HOME: dshHome },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  expect(calendar.days['2026-12-17'].sources.dsh.total).toBe(200)
  const range = await service.getRangeRecords('2026-12-17', '2026-12-18')
  expect(range.records.filter((record) => record.source === 'dsh')).toHaveLength(1)
  expect(sum(range.records.filter((record) => record.source === 'dsh'))).toBe(200)
})

it('$DSH_HOME 等于 ~/.dsh：主来源与 crewdeck-dsh 不重复读', async () => {
  const home = tempDir('crewdeck-dsh-env-same-')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 70, timeMs })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { DSH_HOME: path.join(home, '.dsh') },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  const calendar = await service.getCalendar({ month: '2026-12' })
  expect(calendar.days['2026-12-17'].sources.dsh.total).toBe(70)
  const entry = entries.get('2026-12-17')
  expect(entry.sources['crewdeck-dsh']?.status || 'missing').toBe('missing')
})
it('Crewdeck dsh 可读但 $DSH_HOME 父目录 EACCES：整个 crewdeck-dsh 标 failed，不封账成 ready，恢复后可重试', async () => {
  const home = tempDir('crewdeck-dsh-eacces-env-')
  const envHome = tempDir('crewdeck-dsh-eacces-parent-')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 100, timeMs })
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-crew', id: 'crew', input: 40, timeMs })
  const envRoot = path.join(envHome, 'sessions')
  writeDshLog(envRoot, { folder: 'session-env', id: 'env', input: 90, timeMs })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { DSH_HOME: envHome },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  fs.chmodSync(envHome, 0o000)
  try {
    const calendar = await service.getCalendar({ month: '2026-12' })
    const day = calendar.days['2026-12-17']
    expect(day.status).toBe('ready')
    expect(day.sources.dsh.total).toBe(100)
    expect(day.failedSources).toEqual([
      { id: 'dsh', code: 'EACCES', path: envRoot },
    ])
    expect(entries.get('2026-12-17').sources['crewdeck-dsh'].status).toBe('failed')
    expect(entries.get('2026-12-17').sources['crewdeck-dsh'].complete).toBe(false)
  } finally {
    fs.chmodSync(envHome, 0o700)
  }

  const retried = await service.getCalendar({ month: '2026-12', retryDate: '2026-12-17' })
  expect(retried.days['2026-12-17'].sources.dsh.total).toBe(230)
  expect(retried.days['2026-12-17'].failedSources).toEqual([])
})

it('Crewdeck dsh 目录不存在且 $DSH_HOME/sessions 不可读：失败路径显示实际失败的 $DSH_HOME 目录', async () => {
  const home = tempDir('crewdeck-dsh-env-only-')
  const envHome = tempDir('crewdeck-dsh-env-readfail-')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 70, timeMs })
  const envRoot = path.join(envHome, 'sessions')
  writeDshLog(envRoot, { folder: 'session-env', id: 'env', input: 90, timeMs })

  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { DSH_HOME: envHome },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  fs.chmodSync(envRoot, 0o000)
  try {
    const calendar = await service.getCalendar({ month: '2026-12' })
    const day = calendar.days['2026-12-17']
    expect(day.sources.dsh.total).toBe(70)
    expect(day.failedSources).toEqual([
      { id: 'dsh', code: 'DSH_LOG_ENUMERATION_FAILED', path: envRoot },
    ])
  } finally {
    fs.chmodSync(envRoot, 0o700)
  }
})

it('最早日按根分别探测：$DSH_HOME 父目录 EACCES 不让 Crewdeck dsh 的有效最早日抛错或被推后', async () => {
  const home = tempDir('crewdeck-dsh-earliest-eacces-')
  const envHome = tempDir('crewdeck-dsh-earliest-env-')
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(crewdeckDshRoot(home), { folder: 'session-crew', id: 'crew', input: 40, timeMs })
  writeDshLog(path.join(envHome, 'sessions'), { folder: 'session-env', id: 'env', input: 90, timeMs })

  const { findEarliestCrewdeckDshDate } = require('../../electron/services/usageLogScan/crewdeck')
  const entries = new Map()
  const service = createSharedUsageStatistics({
    homeDir: home,
    env: { DSH_HOME: envHome },
    platform: 'darwin',
    storage: memoryStorage(entries),
    nowFn: () => new Date('2026-12-18T04:00:00.000Z'),
    legacyReadFn: async () => null,
  })

  fs.chmodSync(envHome, 0o000)
  try {
    await expect(findEarliestCrewdeckDshDate({
      homeDir: home,
      env: { DSH_HOME: envHome },
      platform: 'darwin',
      strictScan: true,
    })).resolves.toBe('2026-12-17')

    const calendar = await service.getCalendar({ month: '2026-12' })
    expect(calendar.earliestDate).toBe('2026-12-17')
  } finally {
    fs.chmodSync(envHome, 0o700)
  }
})
