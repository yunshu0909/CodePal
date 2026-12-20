/* @vitest-environment node */
/** 3.0.2 P1：已缓存整段查询走快车道，不排在后台 tick 后面；未缓存 / 要补来源的日子照旧排队。 @module tests/sharedUsage/readFastLane */
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics, dayKey } = require('../../electron/services/sharedUsageStatistics')

const rec = (model, input, timestamp) => ({
  model,
  input,
  output: 2,
  cacheRead: 3,
  cacheCreate: 4,
  timestamp: new Date(timestamp),
  project: 'demo',
})

function fixture(extra = {}) {
  const entries = new Map()
  let now = new Date('2026-09-17T04:00:00Z')
  const storage = {
    read: vi.fn(async (key) => structuredClone(entries.get(key) || null)),
    write: vi.fn(async (key, value) => entries.set(key, structuredClone(value))),
    list: vi.fn(async () => [...entries.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))),
  }
  let hold = false
  let releaseGate = null
  let markStarted = null
  let gatePromise = null
  const scanFn = vi.fn(async (id, start) => {
    if (hold) {
      hold = false
      markStarted?.()
      await gatePromise
    }
    const model = id === 'claude' ? 'claude-opus-5' : id === 'codex' ? 'gpt-6-astra' : 'deepseek-v4-pro'
    return [rec(model, id === 'claude' ? 10 : id === 'codex' ? 20 : 100, start.getTime() + 3600000)]
  })
  const deps = {
    storage,
    scanFn,
    sourceStatusFn: async () => 'present',
    earliestFn: async () => '2026-09-16',
    legacyReadFn: async () => null,
    nowFn: () => now,
    ...extra,
  }
  const service = createSharedUsageStatistics(deps)
  return {
    deps,
    service,
    entries,
    scanFn,
    setNow: (value) => {
      now = new Date(value)
    },
    /** 下一次扫描卡在闸门上，用来模拟后台 tick 重扫今天的大日志 */
    blockNextScan() {
      let startedResolve
      const started = new Promise((resolve) => {
        startedResolve = resolve
      })
      gatePromise = new Promise((resolve) => {
        releaseGate = resolve
      })
      hold = true
      markStarted = startedResolve
      return { started, release: () => releaseGate() }
    },
  }
}

async function within(promise, ms = 120) {
  return Promise.race([
    promise.then((value) => ({ ok: true, value })),
    new Promise((resolve) => setTimeout(() => resolve({ ok: false }), ms)),
  ])
}

const withoutMetrics = ({ metrics, ...rest }) => rest

it('P1 已缓存整段：tick 扫描卡住时 getCalendar/getRangeRecords/getPlanTokens 立即返回，结果与 tick 前一致', async () => {
  const d = fixture()
  await d.service.ensureRange('2026-09-16', '2026-09-18')
  const beforeCalendar = await d.service.getCalendar({ month: '2026-09' })
  const beforeRange = await d.service.getRangeRecords('2026-09-16', '2026-09-18')
  const beforePlan = await d.service.getPlanTokens('codex', { start: '2026-09-16', end: '2026-09-18' })
  d.scanFn.mockClear()

  const gate = d.blockNextScan()
  const tick = d.service.tick()
  await gate.started
  try {
    expect(d.scanFn).toHaveBeenCalledTimes(1)
    const calendar = await within(d.service.getCalendar({ month: '2026-09' }))
    const range = await within(d.service.getRangeRecords('2026-09-16', '2026-09-18'))
    const plan = await within(d.service.getPlanTokens('codex', { start: '2026-09-16', end: '2026-09-18' }))
    expect(calendar.ok).toBe(true)
    expect(range.ok).toBe(true)
    expect(plan.ok).toBe(true)
    expect(calendar.value).toEqual(beforeCalendar)
    expect(withoutMetrics(range.value)).toEqual(withoutMetrics(beforeRange))
    expect(withoutMetrics(plan.value)).toEqual(withoutMetrics(beforePlan))
    expect(plan.value.metrics.cacheHits).toBe(2)
    expect(range.value.metrics.cacheHits).toBe(2)
    // 快车道没有调用扫描器
    expect(d.scanFn).toHaveBeenCalledTimes(1)
  } finally {
    gate.release()
    await tick
  }
})

it('P1 整段里有没缓存的日子：仍然排队等 tick 结束后再填，结果正确', async () => {
  const d = fixture()
  await d.service.ensureRange('2026-09-17', '2026-09-18')
  const gate = d.blockNextScan()
  const tick = d.service.tick()
  await gate.started
  const query = d.service.getRangeRecords('2026-09-16', '2026-09-18')
  expect((await within(query, 60)).ok).toBe(false)
  gate.release()
  await tick
  const result = await query
  expect(new Set(result.records.map((record) => dayKey(record.timestamp)))).toEqual(new Set(['2026-09-16', '2026-09-17']))
  expect(result.records.filter((record) => record.source === 'codex')).toHaveLength(2)
})

it('P1 有补充来源要补的已缓存日子不走快车道，等 tick 后补扫并带回新来源明细', async () => {
  const d = fixture()
  await d.service.ensureRange('2026-09-16', '2026-09-18')
  const agy = {
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async (start) => [rec('gemini-helium', 30, start.getTime() + 3600000)]),
    earliest: vi.fn(async () => '2026-09-16'),
  }
  const service = createSharedUsageStatistics({ ...d.deps, extraSources: { agy } })
  const gate = d.blockNextScan()
  const tick = service.tick()
  await gate.started
  const query = service.getRangeRecords('2026-09-16', '2026-09-18')
  expect((await within(query, 60)).ok).toBe(false)
  gate.release()
  await tick
  const result = await query
  expect(result.records.some((record) => record.source === 'agy' && dayKey(record.timestamp) === '2026-09-16')).toBe(true)
  expect(agy.scan).toHaveBeenCalled()
})