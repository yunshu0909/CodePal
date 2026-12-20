/* @vitest-environment node */
/**
 * 来源根目录版本升级：
 * - 旧缓存（dsh 只含 ~/.dsh）升到新 rootsVersion 后，只补重扫 dsh/claude
 * - 旧日志已清理的天：把新目录里的记录叠加进旧缓存分区
 * - 新目录没有文件的天：dsh/claude 保持原值，绝不清零
 * - codex / agy 等其它来源分区原样不动
 * - 日缓存文件格式不变（不增加 rootsVersion 等字段）
 *
 * 全部在临时假 HOME 中跑，不读真实用户目录。
 * @module tests/sharedUsage/rootsMigration
 */
import { expect, it } from 'vitest'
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
  ROOTS_VERSION,
} = require('../../electron/services/sharedUsageStatistics')

const FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']
const sum = (records) => records.reduce((total, record) => total + FIELDS.reduce((s, f) => s + (record[f] || 0), 0), 0)

function writeDshLog(sessionsRoot, { folder, id, input, timeMs }) {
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
        message: { role: 'assistant', source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
        usage: { inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'session.v3.jsonl.zstd'), zstdCompressSync(Buffer.from(raw)))
}

function writeClaudeLog(projectsRoot, { input, timestamp }) {
  const dir = path.join(projectsRoot, '-Users-u-proj')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'session.jsonl'),
    JSON.stringify({
      timestamp,
      cwd: '/Users/u/Documents/proj-a',
      message: { id: `msg-${input}`, model: 'claude-opus-5', usage: { input_tokens: input, output_tokens: 0 } },
    }) + '\n'
  )
}

function sourcePartition(day, input, model, provider) {
  const timestamp = `${day}T03:00:00.000Z`
  return {
    status: 'ready',
    cutoff: `${day}T16:00:00.000Z`,
    complete: true,
    records: [
      {
        timestamp,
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

function oldDayEntry(day, amounts) {
  return {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    date: day,
    cutoff: `${day}T16:00:00.000Z`,
    revision: 1,
    sources: {
      claude: sourcePartition(day, amounts.claude, 'claude-opus-5'),
      codex: sourcePartition(day, amounts.codex, 'gpt-6-astra', 'openai'),
      dsh: sourcePartition(day, amounts.dsh, 'deepseek-v4-flash'),
      codepal: sourcePartition(day, 1, 'claude-opus-5'),
      agy: sourcePartition(day, amounts.agy, 'gemini-helium', 'google'),
      zcode: sourcePartition(day, 2, 'glm-5', 'zhipu'),
      kimi: sourcePartition(day, 3, 'kimi-k2', 'moonshot'),
      minimax: sourcePartition(day, 4, 'minimax-m2', 'minimax'),
    },
  }
}

it('旧缓存升到新 rootsVersion：dsh/claude 只加新根目录记录，无新文件的天保持原值，其它来源不动', async () => {
  const home = tempDir('roots-migrate-home-')
  const now = new Date('2026-12-19T04:00:00.000Z') // 北京 12-19

  // 新根目录只在 12-17 有文件；12-17 的旧根日志视为已被清理，全靠旧缓存保底
  const timeMs = Date.parse('2026-12-17T10:00:00+08:00')
  writeDshLog(
    path.join(home, 'Library', 'Application Support', 'Crewdeck', 'dsh', 'home', 'sessions'),
    { folder: 'session-crew', id: 'crew', input: 40, timeMs }
  )
  writeClaudeLog(
    path.join(home, 'Library', 'Application Support', 'Crewdeck', '模型接入', 'claude-home', 'projects'),
    { input: 5, timestamp: '2026-12-17T02:00:00.000Z' }
  )

  const entries = new Map()
  entries.set('metadata', {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision: 1,
    dataCutoff: '2026-12-19T00:00:00.000Z',
    lastRunAt: '2026-12-19T00:00:00.000Z',
    earliestDate: '2026-12-17',
    discovered: true,
    openDays: [],
    backgroundVersion: 1,
    sourcesVersion: 2,
    // 旧版本没有 rootsVersion
  })
  entries.set('2026-12-17', oldDayEntry('2026-12-17', { claude: 10, codex: 20, dsh: 100, agy: 30 }))
  entries.set('2026-12-18', oldDayEntry('2026-12-18', { claude: 7, codex: 21, dsh: 50, agy: 31 }))

  const storage = {
    read: async (key) => structuredClone(entries.get(key) || null),
    write: async (key, value) => entries.set(key, structuredClone(value)),
    list: async () => [...entries.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)),
  }

  const service = createSharedUsageStatistics({
    homeDir: home,
    env: {},
    platform: 'darwin',
    storage,
    nowFn: () => now,
    legacyReadFn: async () => null,
  })

  await service.ensureRange('2026-12-17', '2026-12-19')

  const day17 = entries.get('2026-12-17')
  const day18 = entries.get('2026-12-18')

  // 旧日志已清理也能保住旧值，并加上新目录里的记录
  expect(sum(day17.sources.dsh.records)).toBe(140)
  expect(sum(day17.sources.claude.records)).toBe(15)
  // 新目录没有 12-18 的日志：原值保持，不清零
  expect(sum(day18.sources.dsh.records)).toBe(50)
  expect(sum(day18.sources.claude.records)).toBe(7)

  // 其它来源分区原样不动
  for (const day of [['2026-12-17', day17], ['2026-12-18', day18]]) {
    const [key, entry] = day
    expect(entry.sources.codex).toEqual(oldDayEntry(key, { claude: 0, codex: key === '2026-12-17' ? 20 : 21, dsh: 0, agy: 0 }).sources.codex)
    expect(entry.sources.agy).toEqual(oldDayEntry(key, { claude: 0, codex: 0, dsh: 0, agy: key === '2026-12-17' ? 30 : 31 }).sources.agy)
    expect(entry.sources.codepal).toEqual(oldDayEntry(key, { claude: 0, codex: 0, dsh: 0, agy: 0 }).sources.codepal)
  }

  // 日缓存文件格式不变（没有把 rootsVersion 写进日条目）
  expect(Object.keys(day17).sort()).toEqual(['cutoff', 'date', 'revision', 'schemaVersion', 'semantics', 'sources'])
  expect(day17).not.toHaveProperty('rootsVersion')
  expect(day17.sources.dsh).not.toHaveProperty('rootsVersion')

  // 来源根目录版本已写回 metadata
  expect(entries.get('metadata').rootsVersion).toBe(ROOTS_VERSION)
})