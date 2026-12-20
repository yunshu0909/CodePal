/* @vitest-environment node */
/** 3.0.0 新来源（agy / ZCode / Kimi Code / MiniMax Code）接入共享统计：旧缓存兼容、只补新来源、只重试失败来源、最早日重探、供应商一路带着。 @module tests/sharedUsage/extraSources */
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics } = require('../../electron/services/sharedUsageStatistics')

const rec = (n, timestamp, model, extra = {}) => ({ model, input: n, output: 0, cacheRead: 0, cacheCreate: 0, timestamp, project: 'demo', ...extra })

function fixture() {
  const entries = new Map()
  let now = new Date('2026-12-19T04:00:00Z')
  const storage = {
    read: async (k) => structuredClone(entries.get(k) || null),
    write: async (k, v) => entries.set(k, structuredClone(v)),
    list: async () => [...entries.keys()].filter((k) => /^\d{4}-/.test(k)),
  }
  const logs = { claude: true, codex: true, dsh: true }
  const scanFn = vi.fn(async (id, start) => {
    if (!logs[id]) return []
    return [rec(10, start.toISOString(), id === 'claude' ? 'claude-opus-5' : id === 'codex' ? 'gpt-6-astra' : 'deepseek-v4-pro', id === 'codex' ? { provider: 'openai' } : {})]
  })
  const deps = { storage, scanFn, sourceStatusFn: async () => 'present', earliestFn: async () => '2026-12-17', legacyReadFn: async () => null, nowFn: () => now }
  const agy = {
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async (start) => [rec(20, start.toISOString(), 'gemini-helium', { provider: 'google' })]),
    earliest: vi.fn(async () => '2026-12-15'),
  }
  return { entries, deps, scanFn, agy, logs, setNow: (v) => { now = new Date(v) } }
}

it('旧版缓存升级：只补扫新来源，旧来源的记录原样保留（日志已清理也不清零）', async () => {
  const d = fixture()
  const old = createSharedUsageStatistics(d.deps)
  await old.ensureRange('2026-12-17', '2026-12-18')
  const before = structuredClone(d.entries.get('2026-12-17').sources)
  d.logs.claude = false
  d.logs.codex = false
  d.scanFn.mockClear()
  const s = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  await s.ensureRange('2026-12-17', '2026-12-18')
  expect(d.scanFn).not.toHaveBeenCalled()
  expect(d.agy.scan).toHaveBeenCalledTimes(1)
  for (const id of ['claude', 'codex', 'dsh']) expect(d.entries.get('2026-12-17').sources[id]).toEqual(before[id])
  expect((await s.readLegacyDay('2026-12-17')).summary.total).toBe(50)
  // 再查不重复补扫
  await s.ensureRange('2026-12-17', '2026-12-18')
  expect(d.agy.scan).toHaveBeenCalledTimes(1)
})

it('已封账日上新来源失败：定时任务只重试失败的来源，不整天重扫', async () => {
  const d = fixture()
  d.agy.earliest.mockResolvedValue('2026-12-17')
  const old = createSharedUsageStatistics(d.deps)
  await old.ensureRange('2026-12-17', '2026-12-18')
  d.logs.claude = false
  d.agy.scan.mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'EACCES' }))
  const s = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  const c = await s.getCalendar({ month: '2026-12' })
  expect(c.days['2026-12-17'].status).toBe('ready')
  expect(c.days['2026-12-17'].total).toBe(30)
  expect(c.days['2026-12-17'].failedSources).toEqual([{ id: 'agy', code: 'EACCES', path: '~/.gemini/antigravity-cli/brain' }])
  d.scanFn.mockClear()
  d.setNow('2026-12-19T04:06:00Z')
  await s.tick()
  // 今天整天会扫；12-17 这一天的旧来源不能再被扫
  const scannedDays = d.scanFn.mock.calls.map(([, start]) => start.toISOString().slice(0, 10))
  expect(scannedDays.every((day) => day >= '2026-12-18')).toBe(true)
  const day = (await s.getCalendar({ month: '2026-12' })).days['2026-12-17']
  expect(day.status).toBe('ready')
  expect(day.total).toBe(50)
  expect(day.failedSources).toEqual([])
  expect(day.models['claude-opus-5'].total).toBe(10)
})

it('旧版只有总数的日期：新来源的数单独加上去，不被旧总数吞掉', async () => {
  const d = fixture()
  const legacy = { version: 6, date: '2026-12-17', models: { 'gpt-6-astra': { input: 100, output: 0, cacheRead: 0, cacheCreate: 0, total: 100 } }, projects: { demo: { value: 100 } }, summary: { total: 100, input: 100, output: 0, cache: 0 }, generatedAt: '2026-12-17T16:00:00Z' }
  d.deps.sourceStatusFn = async () => 'missing'
  d.deps.legacyReadFn = async (key) => (key === '2026-12-17' ? structuredClone(legacy) : null)
  const s = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  await s.ensureRange('2026-12-17', '2026-12-18')
  expect((await s.readLegacyDay('2026-12-17')).summary.total).toBe(120)
  d.agy.scan.mockImplementation(async (start) => [rec(120, start.toISOString(), 'gemini-helium', { provider: 'google' })])
  const fresh = new Map()
  const s2 = createSharedUsageStatistics({ ...d.deps, storage: { read: async (k) => structuredClone(fresh.get(k) || null), write: async (k, v) => fresh.set(k, structuredClone(v)), list: async () => [...fresh.keys()].filter((k) => /^\d{4}-/.test(k)) }, extraSources: { agy: d.agy } })
  await s2.ensureRange('2026-12-17', '2026-12-18')
  expect((await s2.readLegacyDay('2026-12-17')).summary.total).toBe(220)
})

it('升级后即使已记着最早日，也会探测新来源，取更早的日期；探测过后重启不再探', async () => {
  const d = fixture()
  const old = createSharedUsageStatistics(d.deps)
  expect(await old.getEarliestDate()).toBe('2026-12-17')
  await old.ensureRange('2026-12-17', '2026-12-18')
  const s = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  expect(await s.getEarliestDate()).toBe('2026-12-15')
  await s.ensureRange('2026-12-17', '2026-12-18')
  const restart = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  expect(await restart.getEarliestDate()).toBe('2026-12-15')
  expect(d.agy.earliest).toHaveBeenCalledTimes(1)
})

it('供应商写进日缓存，重启后还在；没有供应商的记录不带这个字段', async () => {
  const d = fixture()
  const s = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  await s.ensureRange('2026-12-17', '2026-12-18')
  const sources = d.entries.get('2026-12-17').sources
  expect(sources.agy.records[0].provider).toBe('google')
  expect(sources.codex.records[0].provider).toBe('openai')
  expect(sources.claude.records[0]).not.toHaveProperty('provider')
  const restart = createSharedUsageStatistics({ ...d.deps, extraSources: { agy: d.agy } })
  await restart.ensureRange('2026-12-17', '2026-12-18')
  expect(d.agy.scan).toHaveBeenCalledTimes(1)
})
