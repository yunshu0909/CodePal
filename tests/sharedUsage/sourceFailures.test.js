/* @vitest-environment node */
/** D1 U-05 / U-04：按来源返回失败原因、日快照形状、范围查询失败原因与价格表补齐。 @module tests/sharedUsage/sourceFailures */
import { it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics } = require('../../electron/services/sharedUsageStatistics')

const rec = (model, input, timestamp = '2026-09-17T03:00:00Z') => ({
  model,
  input,
  output: 2,
  cacheRead: 3,
  cacheCreate: 4,
  timestamp,
  project: 'one',
})

function fixture(extra = {}) {
  const entries = new Map()
  const storage = {
    read: vi.fn(async (key) => structuredClone(entries.get(key) || null)),
    write: vi.fn(async (key, value) => entries.set(key, structuredClone(value))),
    list: vi.fn(async () => [...entries.keys()].filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k))),
  }
  let instant = new Date('2026-09-17T04:00:00Z')
  const scanFn = vi.fn(async (id) => [
    rec(id === 'claude' ? 'claude-opus-5' : id === 'codex' ? 'gpt-6-astra' : 'deepseek-v4-pro', id === 'claude' ? 10 : id === 'codex' ? 20 : 100),
  ])
  const deps = {
    homeDir: '/home/tester',
    storage,
    scanFn,
    sourceStatusFn: async () => 'present',
    earliestFn: async () => '2026-09-17',
    legacyReadFn: async () => null,
    nowFn: () => instant,
    ...extra,
  }
  return { ...deps, service: createSharedUsageStatistics(deps), entries, setNow: (value) => { instant = new Date(value) } }
}

it('U-05 一个工具读不出：部分失败日 ready，合计不含失败来源，failedSources 带错误码和 ~ 路径', async () => {
  const d = fixture({
    scanFn: vi.fn(async (id) => {
      if (id === 'dsh') throw Object.assign(Error('permission denied'), { code: 'EACCES' })
      return [rec(id === 'claude' ? 'claude-opus-5' : 'gpt-6-astra', id === 'claude' ? 10 : 20)]
    }),
  })
  const calendar = await d.service.getCalendar({ month: '2026-09' })
  const day = calendar.days['2026-09-17']
  expect(day.status).toBe('ready')
  expect(day.total).toBe(48)
  expect(day.models['claude-opus-5']).toEqual({ input: 10, output: 2, cacheRead: 3, cacheCreate: 4, total: 19 })
  expect(day.models['gpt-6-astra']).toEqual({ input: 20, output: 2, cacheRead: 3, cacheCreate: 4, total: 29 })
  expect(day.models['deepseek-v4-pro']).toBeUndefined()
  expect(day.sources.claude).toEqual({
    total: 19,
    models: { 'claude-opus-5': { input: 10, output: 2, cacheRead: 3, cacheCreate: 4, total: 19 } },
  })
  expect(day.sources.codex).toEqual({
    total: 29,
    models: { 'gpt-6-astra': { input: 20, output: 2, cacheRead: 3, cacheCreate: 4, total: 29 } },
  })
  expect(day.sources.dsh).toBeUndefined()
  expect(day.failedSources).toEqual([{ id: 'dsh', code: 'EACCES', path: '~/.dsh/sessions' }])
  // 部分失败日算进合计，不算进 failedDays / complete
  expect(calendar.total).toBe(48)
  expect(calendar.failedDays).toBe(0)
  expect(calendar.complete).toBe(true)
})

it('U-05 全部读失败才 failed，failedSources 逐项带错误码与根目录', async () => {
  const deny = () => Promise.reject(Object.assign(Error('denied'), { code: 'EACCES' }))
  const d = fixture({
    sourceStatusFn: async () => 'present',
    scanFn: vi.fn(async () => { await deny(); }),
  })
  const calendar = await d.service.getCalendar({ month: '2026-09' })
  const day = calendar.days['2026-09-17']
  expect(day.status).toBe('failed')
  expect(day.total).toBe(0)
  expect(day.models).toEqual({})
  expect(day.sources).toEqual({})
  expect(day.failedSources).toEqual([
    { id: 'claude', code: 'EACCES', path: '~/.claude/projects' },
    { id: 'codex', code: 'EACCES', path: '~/.codex/sessions' },
    { id: 'dsh', code: 'EACCES', path: '~/.dsh/sessions' },
  ])
  expect(calendar.failedDays).toBe(1)
  expect(calendar.complete).toBe(false)
  // 整天报错的旧行为保留：ensure 抛 SOURCE_FAILED，今天聚合也抛
  await expect(d.service.readLegacyDay('2026-09-17', { ensure: true })).rejects.toThrow('SOURCE_FAILED')
  await expect(d.service.getTodayAggregates()).rejects.toThrow('SOURCE_FAILED')
})

it('U-05 部分失败时 readLegacyDay / getTodayAggregates 照常返回读成功部分', async () => {
  const d = fixture({
    scanFn: vi.fn(async (id) => {
      if (id === 'dsh') throw Object.assign(Error('io'), { code: 'EIO' })
      return [rec(id === 'claude' ? 'claude-opus-5' : 'gpt-6-astra', id === 'claude' ? 10 : 20)]
    }),
  })
  const legacy = await d.service.readLegacyDay('2026-09-17', { ensure: true })
  expect(legacy.summary.total).toBe(48)
  expect(legacy.models['deepseek-v4-pro']).toBeUndefined()
  const today = await d.service.getTodayAggregates()
  expect(today.recordCount).toBe(2)
  expect(today.models.get('claude-opus-5').total).toBe(19)
  expect(today.models.get('gpt-6-astra').total).toBe(29)
  expect(today.models.has('deepseek-v4-pro')).toBe(false)
})

it('U-05 sources[id].models 只放读成功且有用量的来源；missing 来源不出现也不挡 ready', async () => {
  const d = fixture({
    sourceStatusFn: async (id) => (id === 'codex' ? 'missing' : 'present'),
    scanFn: vi.fn(async (id) => {
      if (id === 'claude') return [rec('claude-opus-5', 10)]
      return []
    }),
  })
  const day = (await d.service.getCalendar({ month: '2026-09' })).days['2026-09-17']
  expect(day.status).toBe('ready')
  expect(Object.keys(day.sources)).toEqual(['claude'])
  expect(day.sources.claude).toEqual({
    total: 19,
    models: { 'claude-opus-5': { input: 10, output: 2, cacheRead: 3, cacheCreate: 4, total: 19 } },
  })
  expect(day.failedSources).toEqual([])
})

it('U-05 legacy 日子：legacy 记成 { total } 不带 models，补充来源单独加', async () => {
  const legacy = {
    version: 6,
    date: '2026-09-16',
    models: { 'gpt-6-astra': { input: 100, output: 0, cacheRead: 0, cacheCreate: 0, total: 100 } },
    projects: { demo: { value: 100 } },
    summary: { total: 100, input: 100, output: 0, cache: 0 },
    generatedAt: '2026-09-16T16:00:00Z',
  }
  const d = fixture({
    earliestFn: async () => '2026-09-16',
    sourceStatusFn: async () => 'missing',
    legacyReadFn: async (key) => (key === '2026-09-16' ? structuredClone(legacy) : null),
    extraSources: {
      agy: {
        status: vi.fn(async () => 'present'),
        scan: vi.fn(async (start) => [rec('gemini-helium', 20, new Date(start).toISOString())]),
        earliest: vi.fn(async () => '2026-09-16'),
      },
    },
  })
  const day = (await d.service.getCalendar({ month: '2026-09' })).days['2026-09-16']
  expect(day.status).toBe('ready')
  expect(day.legacy).toBe(true)
  expect(day.total).toBe(129)
  expect(day.sources.legacy).toEqual({ total: 100 })
  expect(day.sources.legacy).not.toHaveProperty('models')
  expect(day.sources.agy).toEqual({
    total: 29,
    models: { 'gemini-helium': { input: 20, output: 2, cacheRead: 3, cacheCreate: 4, total: 29 } },
  })
  expect(day.models['gpt-6-astra'].total).toBe(100)
  expect(day.models['gemini-helium'].total).toBe(29)
  expect(day.failedSources).toEqual([])
})

it('U-05 getRangeRecords 返回 failedReasons（错误码 + ~ 路径）', async () => {
  const d = fixture({
    scanFn: vi.fn(async (id) => {
      if (id === 'dsh') throw Object.assign(Error('permission denied'), { code: 'EACCES' })
      return [rec(id === 'claude' ? 'claude-opus-5' : 'gpt-6-astra', id === 'claude' ? 10 : 20)]
    }),
  })
  const range = await d.service.getRangeRecords('2026-09-17', '2026-09-18')
  expect(range.failedSources).toEqual(['dsh'])
  expect(range.failedReasons).toEqual({ dsh: { code: 'EACCES', path: '~/.dsh/sessions' } })
  expect(range.records.map((r) => r.source).sort()).toEqual(['claude', 'codex'])
})

it('U-05 各补充来源失败时路径取各自 Roots 第一个；codepal 取后台目录', async () => {
  const failing = (id) => ({
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async () => { throw Object.assign(Error(id), { code: 'EACCES' }) }),
    earliest: vi.fn(async () => null),
  })
  const d = fixture({
    sourceStatusFn: async () => 'missing',
    scanFn: vi.fn(async () => { throw Object.assign(Error('primary'), { code: 'EACCES' }) }),
    background: failing('codepal'),
    extraSources: {
      agy: failing('agy'),
      zcode: failing('zcode'),
      kimi: failing('kimi'),
      minimax: failing('minimax'),
    },
  })
  const day = (await d.service.getCalendar({ month: '2026-09' })).days['2026-09-17']
  // 主来源 missing，只有补充来源存在且全部失败 → 这天 failed，但只列实际存在的失败来源
  expect(day.status).toBe('failed')
  expect(Object.fromEntries(day.failedSources.map((f) => [f.id, f.path]))).toEqual({
    codepal: '~/Library/Application Support/CodePal/models/claude-home/projects',
    agy: '~/.gemini/antigravity-cli/brain',
    zcode: '~/.zcode/cli/db/db.sqlite',
    kimi: '~/.kimi-code',
    minimax: '~/.minimax/v2/sqlite/runtime-state.sqlite',
  })
})

it('1-2 有效旧总数加补充来源失败仍为 ready，保留旧总数、不抛 SOURCE_FAILED', async () => {
  const legacy = {
    version: 6,
    date: '2026-09-16',
    models: { 'gpt-6-astra': { input: 100, output: 0, cacheRead: 0, cacheCreate: 0, total: 100 } },
    projects: { demo: { value: 100 } },
    summary: { total: 100, input: 100, output: 0, cache: 0 },
    generatedAt: '2026-09-16T16:00:00Z',
  }
  const d = fixture({
    earliestFn: async () => '2026-09-16',
    nowFn: () => new Date('2026-09-16T04:00:00Z'),
    sourceStatusFn: async () => 'missing',
    legacyReadFn: async (key) => (key === '2026-09-16' ? structuredClone(legacy) : null),
    extraSources: {
      agy: {
        status: vi.fn(async () => 'present'),
        scan: vi.fn(async () => { throw Object.assign(Error('permission denied'), { code: 'EACCES' }) }),
        earliest: vi.fn(async () => '2026-09-16'),
      },
    },
  })
  const calendar = await d.service.getCalendar({ month: '2026-09' })
  const day = calendar.days['2026-09-16']
  expect(day.status).toBe('ready')
  expect(day.legacy).toBe(true)
  expect(day.total).toBe(100)
  expect(day.failedSources).toEqual([{ id: 'agy', code: 'EACCES', path: '~/.gemini/antigravity-cli/brain' }])
  expect(calendar.total).toBe(100)
  expect(calendar.failedDays).toBe(0)
  expect(calendar.complete).toBe(true)
  const legacyRead = await d.service.readLegacyDay('2026-09-16', { ensure: true })
  expect(legacyRead.summary.total).toBe(100)
  expect(legacyRead.calendarSourceChecked).toBe(false)
})

it('1-2 可读但无记录 + 有用量来源失败且无旧总数：整日 failed，今天聚合报 SOURCE_FAILED', async () => {
  const d = fixture({
    sourceStatusFn: async (id) => (id === 'dsh' ? 'missing' : 'present'),
    scanFn: vi.fn(async (id) => {
      if (id === 'codex') throw Object.assign(Error('permission denied'), { code: 'EACCES' })
      return []
    }),
  })
  const calendar = await d.service.getCalendar({ month: '2026-09' })
  const day = calendar.days['2026-09-17']
  expect(day.status).toBe('failed')
  expect(day.total).toBe(0)
  expect(day.models).toEqual({})
  expect(day.failedSources).toEqual([{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }])
  expect(calendar.failedDays).toBe(1)
  expect(calendar.complete).toBe(false)
  await expect(d.service.readLegacyDay('2026-09-17', { ensure: true })).rejects.toThrow('SOURCE_FAILED')
  await expect(d.service.getTodayAggregates()).rejects.toThrow('SOURCE_FAILED')
})

it('1-3 单独 readLegacyDay 也登记失败来源重试；恢复后 tick 只重扫失败来源并恢复；部分结果不标已核验', async () => {
  let deny = true
  const d = fixture({
    earliestFn: async () => '2026-12-19',
    nowFn: () => new Date('2026-12-20T04:00:00Z'),
    sourceStatusFn: async (id) => (id === 'dsh' ? 'missing' : 'present'),
    scanFn: vi.fn(async (id, start) => {
      if (id === 'codex') {
        if (deny) throw Object.assign(Error('permission denied'), { code: 'EACCES' })
        return [rec('gpt-6-astra', 100, new Date(start).toISOString())]
      }
      if (id === 'claude') return [rec('claude-opus-5', 10, new Date(start).toISOString())]
      return []
    }),
  })
  const firstRead = await d.service.readLegacyDay('2026-12-19', { ensure: true })
  expect(firstRead.summary.total).toBe(19)
  expect(firstRead.calendarSourceChecked).toBe(false)
  d.scanFn.mockClear()
  deny = false
  await d.service.tick()
  await d.service.tick()
  const dec19Start = '2026-12-18T16:00:00.000Z'
  const dec19ScannedIds = d.scanFn.mock.calls
    .filter(([, start]) => new Date(start).toISOString() === dec19Start)
    .map(([id]) => id)
  expect(dec19ScannedIds).toEqual(['codex'])
  const recovered = await d.service.readLegacyDay('2026-12-19', { ensure: true })
  expect(recovered.summary.total).toBe(128)
  expect(recovered.calendarSourceChecked).toBe(true)
})

it('1-8 异常文字不进入失败原因：只放行稳定错误码，其余 UNKNOWN；路径只由来源目录生成', async () => {
  const d = fixture({
    scanFn: vi.fn(async (id) => {
      if (id === 'dsh') throw Error('EACCES: 读取失败 /home/tester/.dsh/sessions/secret-project/file.jsonl')
      if (id === 'codex') throw Error('SOURCE_NOT_DIRECTORY')
      return [rec('claude-opus-5', 10)]
    }),
  })
  const calendar = await d.service.getCalendar({ month: '2026-09' })
  const day = calendar.days['2026-09-17']
  expect(day.status).toBe('ready')
  expect(day.failedSources).toEqual([
    { id: 'codex', code: 'SOURCE_NOT_DIRECTORY', path: '~/.codex/sessions' },
    { id: 'dsh', code: 'UNKNOWN', path: '~/.dsh/sessions' },
  ])
  const range = await d.service.getRangeRecords('2026-09-17', '2026-09-18')
  expect(range.failedReasons).toEqual({
    codex: { code: 'SOURCE_NOT_DIRECTORY', path: '~/.codex/sessions' },
    dsh: { code: 'UNKNOWN', path: '~/.dsh/sessions' },
  })
  expect(JSON.stringify(day.failedSources)).not.toContain('secret-project')
  expect(JSON.stringify(range.failedReasons)).not.toContain('secret-project')
})
