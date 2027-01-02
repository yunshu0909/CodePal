/* @vitest-environment node */
/** 3.0.2 P1 返工：读接口只读已发布快照、全程同步；Astra 三个时序回归与残缺主来源补账。 @module tests/sharedUsage/readFastLane */
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics, dayKey, SCHEMA, SEMANTICS } = require('../../electron/services/sharedUsageStatistics')
const { createPlanHistory } = require('../../electron/services/plan/planHistoryService')

const rec = (model, input, timestamp, extra = {}) => ({
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheCreate: 0,
  timestamp: new Date(timestamp),
  project: 'demo',
  ...extra,
})

function controlledScan(base) {
  let block = null
  const fn = vi.fn(async (id, start, end) => {
    if (block) {
      const current = block
      block = null
      current.start()
      await current.gate
    }
    return base(id, start, end)
  })
  fn.blockNext = () => {
    let startResolve
    let releaseResolve
    const started = new Promise((resolve) => {
      startResolve = resolve
    })
    const gate = new Promise((resolve) => {
      releaseResolve = resolve
    })
    block = { start: () => startResolve(), gate }
    return { started, release: () => releaseResolve() }
  }
  return fn
}

function harness({ now = '2026-09-17T04:00:00Z', scan = async () => [], earliestFn = async () => '2026-09-16', entries = new Map() } = {}) {
  let scanImpl = scan
  const map = entries
  const reads = []
  const writes = []
  let readGate = null
  let writeGate = null
  const storage = {
    read: vi.fn(async (key) => {
      reads.push(key)
      const value = structuredClone(map.get(key) || null)
      if (readGate && !readGate.done && readGate.match(key)) {
        readGate.done = true
        readGate.entered()
        await readGate.gate
      }
      return value
    }),
    write: vi.fn(async (key, value) => {
      writes.push(key)
      if (writeGate && !writeGate.done && writeGate.match(key)) {
        writeGate.done = true
        writeGate.entered()
        await writeGate.gate
      }
      map.set(key, structuredClone(value))
    }),
    list: vi.fn(async () => [...map.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))),
  }
  let nowDate = new Date(now)
  const scanFn = controlledScan((...args) => scanImpl(...args))
  const make = (options = {}) =>
    createSharedUsageStatistics({
      storage,
      scanFn,
      sourceStatusFn: async () => 'present',
      earliestFn,
      legacyReadFn: async () => null,
      nowFn: () => nowDate,
      ...options,
    })
  return {
    map,
    storage,
    reads,
    writes,
    scanFn,
    make,
    setScan: (fn) => {
      scanImpl = fn
    },
    setNow: (value) => {
      nowDate = new Date(value)
    },
    armRead(match) {
      let enteredResolve
      let releaseResolve
      const entered = new Promise((resolve) => {
        enteredResolve = resolve
      })
      const gate = new Promise((resolve) => {
        releaseResolve = resolve
      })
      readGate = {
        match: typeof match === 'function' ? match : (key) => key === match,
        done: false,
        entered: () => enteredResolve(),
        gate,
      }
      return { entered, release: () => releaseResolve() }
    },
    armWrite(match) {
      let enteredResolve
      let releaseResolve
      const entered = new Promise((resolve) => {
        enteredResolve = resolve
      })
      const gate = new Promise((resolve) => {
        releaseResolve = resolve
      })
      writeGate = {
        match: typeof match === 'function' ? match : (key) => key === match,
        done: false,
        entered: () => enteredResolve(),
        gate,
      }
      return { entered, release: () => releaseResolve() }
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

it('P1 返工：慢 tick 期间已缓存日期的三个接口只读上一份快照，不读盘不扫描，数值/cutoff/revision 一致；tick 后拿到新快照', async () => {
  const cutoffAt = (end) => end.getTime() >= Date.parse('2026-09-17T04:02:00Z')
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const key = dayKey(start)
    const base = key === '2026-09-16' ? 5 : 10
    const timestamp = start.getTime() + 3600000
    if (key === '2026-09-17' && cutoffAt(end))
      return [rec('gpt-6-astra', base, timestamp), rec('gpt-6-astra', 20, '2026-09-17T04:04:00Z')]
    return [rec('gpt-6-astra', base, timestamp)]
  })
  const service = h.make({ earliestFn: async () => '2026-09-16' })
  await service.ensureRange('2026-09-16', '2026-09-18')
  const beforeCalendar = await service.getCalendar({ month: '2026-09' })
  const beforeRange = withoutMetrics(await service.getRangeRecords('2026-09-16', '2026-09-18'))
  const beforePlan = withoutMetrics(await service.getPlanTokens('codex', { start: '2026-09-16', end: '2026-09-18' }))
  expect(beforeCalendar.total).toBe(15)
  expect(beforeCalendar.generatedAt).toBe('2026-09-17T04:00:00.000Z')

  h.setNow('2026-09-17T04:05:00Z')
  h.scanFn.mockClear()
  h.reads.length = 0
  const gate = h.scanFn.blockNext()
  const tick = service.tick()
  await gate.started
  try {
    const calendar = await within(service.getCalendar({ month: '2026-09' }))
    const range = await within(service.getRangeRecords('2026-09-16', '2026-09-18'))
    const plan = await within(service.getPlanTokens('codex', { start: '2026-09-16', end: '2026-09-18' }))
    expect(calendar.ok).toBe(true)
    expect(range.ok).toBe(true)
    expect(plan.ok).toBe(true)
    expect(calendar.value.total).toBe(15)
    expect(calendar.value.generatedAt).toBe('2026-09-17T04:00:00.000Z')
    expect(calendar.value.revision).toBe(beforeCalendar.revision)
    expect(withoutMetrics(range.value)).toEqual(beforeRange)
    expect(withoutMetrics(plan.value)).toEqual(beforePlan)
    expect(range.value.revision).toBe(beforeCalendar.revision)
    expect(plan.value.revision).toBe(beforeCalendar.revision)
    // 快车道全程同步：不读盘，也不调扫描器
    expect(h.reads).toEqual([])
    expect(h.scanFn).toHaveBeenCalledTimes(1)
  } finally {
    gate.release()
    await tick
  }
  const calendarAfter = await service.getCalendar({ month: '2026-09' })
  const rangeAfter = await service.getRangeRecords('2026-09-16', '2026-09-18')
  const planAfter = await service.getPlanTokens('codex', { start: '2026-09-16', end: '2026-09-18' })
  expect(calendarAfter.total).toBe(35)
  expect(calendarAfter.generatedAt).toBe('2026-09-17T04:05:00.000Z')
  expect(calendarAfter.revision).toBe(beforeCalendar.revision + 1)
  // 取区间每天按 来源 + 供应商 + 模型 合成一行：09-16 是 5，09-17 是 10 + 20
  expect(rangeAfter.records.filter((r) => r.source === 'codex').map((r) => r.input)).toEqual([5, 30])
  expect(rangeAfter.cutoff).toBe('2026-09-17T04:05:00.000Z')
  expect(planAfter.records.map((r) => r.input)).toEqual([5, 10, 20])
  expect(planAfter.cutoff).toBe('2026-09-17T04:05:00.000Z')
})

it('P1 返工：bootstrap 在慢 tick 前预热本月/上月/卡最后周期并发布快照，tick 期间可直接读快照', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start) => {
    if (id !== 'codex') return []
    return [rec('gpt-6-astra', 10, start.getTime() + 3600000)]
  })
  const warm = h.make({ earliestFn: async () => '2026-07-10' })
  await warm.ensureRange('2026-07-10', '2026-07-12')
  await warm.ensureRange('2026-08-01', '2026-09-18')
  h.setNow('2026-09-17T04:05:00Z')
  h.reads.length = 0
  h.scanFn.mockClear()
  const gate = h.scanFn.blockNext()
  const service = h.make({ earliestFn: async () => '2026-07-10' })
  const boot = service.bootstrap([{ start: '2026-07-10', end: '2026-07-12' }])
  await gate.started
  try {
    h.reads.length = 0
    const calendar = await within(service.getCalendar({ month: '2026-08' }))
    const range = await within(service.getRangeRecords('2026-07-10', '2026-07-12'))
    const plan = await within(service.getPlanTokens('codex', { start: '2026-07-10', end: '2026-07-12' }))
    expect(calendar.ok).toBe(true)
    expect(range.ok).toBe(true)
    expect(plan.ok).toBe(true)
    expect(Object.keys(calendar.value.days)).toHaveLength(31)
    expect(range.value.records.some((r) => r.source === 'codex' && dayKey(r.timestamp) === '2026-07-10')).toBe(true)
    expect(plan.value.records.some((r) => dayKey(r.timestamp) === '2026-07-10')).toBe(true)
    expect(calendar.value.generatedAt).toBe('2026-09-17T04:00:00.000Z')
    expect(h.reads).toEqual([])
  } finally {
    gate.release()
    await boot
  }
  const after = await service.getCalendar({ month: '2026-08' })
  expect(after.generatedAt).toBe('2026-09-17T04:05:00.000Z')
})

it('P1 返工：整段里有没缓存的日子仍然排队等 tick 结束后再填，结果正确', async () => {
  const h = harness()
  h.setScan(async (id, start) => [rec(id === 'codex' ? 'gpt-6-astra' : 'claude-opus-5', 10, start.getTime() + 3600000)])
  const service = h.make()
  await service.ensureRange('2026-09-17', '2026-09-18')
  const gate = h.scanFn.blockNext()
  const tick = service.tick()
  await gate.started
  const query = service.getRangeRecords('2026-09-16', '2026-09-18')
  expect((await within(query, 60)).ok).toBe(false)
  gate.release()
  await tick
  const result = await query
  expect(new Set(result.records.map((record) => dayKey(record.timestamp)))).toEqual(new Set(['2026-09-16', '2026-09-17']))
  expect(result.pending).toBe(false)
})

it('P1 返工：有补充来源要补的已缓存日子不走快车道，等 tick 后补扫并带回新来源明细', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start) => [rec(id === 'codex' ? 'gpt-6-astra' : 'claude-opus-5', 10, start.getTime() + 3600000)])
  const warm = h.make({ earliestFn: async () => '2026-08-15' })
  await warm.tick()
  await warm.ensureRange('2026-08-15', '2026-08-16')
  const agy = {
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async (start) => [rec('gemini-helium', 30, start.getTime() + 3600000)]),
    earliest: vi.fn(async () => '2026-08-15'),
  }
  const gate = h.scanFn.blockNext()
  const service = h.make({ earliestFn: async () => '2026-08-15', extraSources: { agy } })
  const boot = service.bootstrap([])
  await gate.started
  const query = service.getRangeRecords('2026-08-15', '2026-08-16')
  expect((await within(query, 60)).ok).toBe(false)
  gate.release()
  await boot
  const result = await query
  expect(result.records.some((record) => record.source === 'agy' && dayKey(record.timestamp) === '2026-08-15')).toBe(true)
  expect(agy.scan).toHaveBeenCalled()
})

it('P1 返工 Astra 1-1：跨日启动查询与 tick 并发，迟到的旧盘读不能把已封账日写回旧数', async () => {
  const h = harness({ now: '2026-12-18T15:55:00Z', earliestFn: async () => '2026-12-18' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const input = end.getTime() >= Date.parse('2026-12-18T15:58:00Z') ? 30 : 10
    return [rec('gpt-6-astra', input, '2026-12-18T10:00:00Z')]
  })
  const old = h.make({ earliestFn: async () => '2026-12-18' })
  await old.ensureRange('2026-12-18', '2026-12-19')
  expect(h.map.get('2026-12-18').sources.codex.complete).toBe(false)
  // 跨日启动时元数据里可能还没有截止时间，查询按当前时刻补到整天
  const metadata = h.map.get('metadata')
  metadata.dataCutoff = null
  h.map.set('metadata', metadata)
  h.setNow('2026-12-18T16:05:00Z')
  const agy = {
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async () => []),
    earliest: vi.fn(async () => '2026-12-18'),
  }
  const gate = h.armRead((key) => key === '2026-12-18')
  const service = h.make({ earliestFn: async () => '2026-12-18', extraSources: { agy } })
  const query = service.getRangeRecords('2026-12-18', '2026-12-19')
  await gate.entered
  const tick = service.tick()
  expect((await within(tick, 50)).ok).toBe(false)
  gate.release()
  await Promise.all([query, tick])
  const day = h.map.get('2026-12-18')
  expect(day.sources.codex.records.map((record) => record.input)).toEqual([30])
  expect(day.sources.codex.complete).toBe(true)
  const result = await service.getRangeRecords('2026-12-18', '2026-12-19')
  expect(result.records.filter((record) => record.source === 'codex').map((record) => record.input)).toEqual([30])
  expect(result.pending).toBe(false)
  // 再 tick 与重建服务再 tick 都不会回落
  h.setNow('2026-12-18T16:10:00Z')
  await service.tick()
  const restart = h.make({ earliestFn: async () => '2026-12-18', extraSources: { agy } })
  await restart.tick()
  expect(h.map.get('2026-12-18').sources.codex.records.map((record) => record.input)).toEqual([30])
  expect((await restart.getRangeRecords('2026-12-18', '2026-12-19')).pending).toBe(false)
})

it('P1 返工 Astra 1-2：刷新写完日缓存但还没结束时，三个接口看到同一份旧快照；结束后一起切到新快照', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const first = rec('gpt-6-astra', 10, '2026-09-17T03:00:00Z')
    if (end.getTime() >= Date.parse('2026-09-17T04:05:00Z'))
      return [first, rec('gpt-6-astra', 20, '2026-09-17T04:02:00Z')]
    return [first]
  })
  const service = h.make()
  await service.tick()
  const initial = await service.getCalendar({ month: '2026-09' })
  expect(initial.total).toBe(10)
  expect(initial.generatedAt).toBe('2026-09-17T04:00:00.000Z')
  const oldRevision = initial.revision
  h.setNow('2026-09-17T04:05:00Z')
  const gate = h.armWrite((key) => key === 'metadata')
  const tick = service.tick()
  await gate.entered
  try {
    const calendar = await service.getCalendar({ month: '2026-09' })
    const range = await service.getRangeRecords('2026-09-17', '2026-09-18')
    const plan = await service.getPlanTokens('codex', { start: '2026-09-17', end: '2026-09-18' })
    expect(calendar.total).toBe(10)
    expect(calendar.generatedAt).toBe('2026-09-17T04:00:00.000Z')
    expect(calendar.revision).toBe(oldRevision)
    expect(range.records.map((record) => record.input)).toEqual([10])
    expect(range.cutoff).toBe('2026-09-17T04:00:00.000Z')
    expect(range.revision).toBe(oldRevision)
    expect(plan.records.map((record) => record.input)).toEqual([10])
    expect(plan.cutoff).toBe('2026-09-17T04:00:00.000Z')
    expect(plan.revision).toBe(oldRevision)
    expect(calendar.days['2026-09-17'].total).toBe(10)
  } finally {
    gate.release()
    await tick
  }
  const calendar = await service.getCalendar({ month: '2026-09' })
  const range = await service.getRangeRecords('2026-09-17', '2026-09-18')
  const plan = await service.getPlanTokens('codex', { start: '2026-09-17', end: '2026-09-18' })
  expect(calendar.total).toBe(30)
  expect(calendar.generatedAt).toBe('2026-09-17T04:05:00.000Z')
  expect(calendar.revision).toBe(oldRevision + 1)
  expect(range.records.map((record) => record.input)).toEqual([30])
  expect(range.cutoff).toBe('2026-09-17T04:05:00.000Z')
  expect(range.revision).toBe(oldRevision + 1)
  expect(plan.records.map((record) => record.input)).toEqual([10, 20])
  expect(plan.cutoff).toBe('2026-09-17T04:05:00.000Z')
  expect(plan.revision).toBe(oldRevision + 1)
})

async function timing13(h, queryKind) {
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const key = dayKey(start)
    if (key === '2026-12-18') return [rec('gpt-6-astra', 20, '2026-12-18T03:00:00Z')]
    if (key === '2026-12-19') return [rec('gpt-6-astra', 10, '2026-12-19T03:00:00Z')]
    if (key === '2026-12-20' && end.getTime() >= Date.parse('2026-12-19T16:01:00Z'))
      return [rec('gpt-6-astra', 40, '2026-12-19T16:01:00Z')]
    return []
  })
  const old = h.make({ earliestFn: async () => '2026-12-18' })
  await old.ensureRange('2026-12-18', '2026-12-20')
  h.setNow('2026-12-19T16:05:00Z')
  const gate = h.armRead((key) => key === '2026-12-18')
  const service = h.make({ earliestFn: async () => '2026-12-18' })
  const request = () =>
    queryKind === 'range'
      ? service.getRangeRecords('2026-12-18', '2026-12-21')
      : service.getPlanTokens('codex', { start: '2026-12-18', end: '2026-12-21' })
  const query = request()
  await gate.entered
  const tick = service.tick()
  const tickEarly = await within(tick, 50)
  gate.release()
  const [first] = await Promise.all([query, tick])
  const total = first.records.reduce((sum, record) => sum + record.input, 0)
  // 发布批次换了以后，日期列表与投影必须绑定同一份快照：要么仍是旧截止的 30/pending，要么完整是 00:05 的 70
  if (first.cutoff === '2026-12-19T16:05:00.000Z') {
    expect(total).toBe(70)
    expect(first.pending).toBe(false)
  } else {
    expect(first.cutoff).toBe('2026-12-19T15:55:00.000Z')
    expect(total).toBe(30)
    expect(first.pending).toBe(true)
  }
  const second = await request()
  expect(second.cutoff).toBe('2026-12-19T16:05:00.000Z')
  expect(second.revision).toBe(first.revision)
  expect(second.records.reduce((sum, record) => sum + record.input, 0)).toBe(70)
  return tickEarly
}

it('P1 返工 Astra 1-3：读盘期间不能跨过一次发布漏掉新增日（getRangeRecords）', async () => {
  const h = harness({ now: '2026-12-19T15:55:00Z' })
  const tickEarly = await timing13(h, 'range')
  // 新做法下读盘在队列内，tick 排在后面，不会边读盘边完成发布
  expect(tickEarly.ok).toBe(false)
})

it('P1 返工 Astra 1-3：读盘期间不能跨过一次发布漏掉新增日（getPlanTokens）', async () => {
  const h = harness({ now: '2026-12-19T15:55:00Z' })
  const tickEarly = await timing13(h, 'plan')
  expect(tickEarly.ok).toBe(false)
})

it('P1 返工：已有残缺主来源的旧封账日要重新进入补账，补齐主来源后才封账', async () => {
  const timestamp = '2026-09-16T17:00:00.000Z'
  const day = {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    date: '2026-09-17',
    cutoff: '2026-09-17T04:00:00.000Z',
    revision: 1,
    sources: {
      claude: { status: 'ready', records: [], cutoff: '2026-09-17T04:00:00.000Z', complete: false },
      codex: {
        status: 'ready',
        records: [{ timestamp, model: 'gpt-6-astra', project: 'demo', input: 5, output: 0, cacheRead: 0, cacheCreate: 0 }],
        cutoff: '2026-09-17T04:00:00.000Z',
        complete: false,
      },
      dsh: { status: 'ready', records: [], cutoff: '2026-09-17T04:00:00.000Z', complete: false },
    },
  }
  const metadata = {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision: 1,
    dataCutoff: '2026-09-17T16:10:00.000Z',
    earliestDate: '2026-09-17',
    lastRunAt: null,
    discovered: true,
    openDays: [],
  }
  const entries = new Map([
    ['metadata', metadata],
    ['2026-09-17', day],
  ])
  const h = harness({ now: '2026-09-18T04:00:00Z', entries })
  h.setScan(async (id, start) => {
    if (id === 'codex') return [rec('gpt-6-astra', 10, start.getTime() + 3600000)]
    return []
  })
  const agy = {
    status: vi.fn(async () => 'present'),
    scan: vi.fn(async (start) => [rec('gemini-helium', 7, start.getTime() + 3600000)]),
    earliest: vi.fn(async () => '2026-09-17'),
  }
  const service = h.make({ earliestFn: async () => '2026-09-17', extraSources: { agy } })
  const result = await service.getRangeRecords('2026-09-17', '2026-09-18')
  const entry = h.map.get('2026-09-17')
  expect(entry.sources.codex.complete).toBe(true)
  expect(entry.sources.codex.records.map((record) => record.input)).toEqual([10])
  expect(entry.sources.agy.records.map((record) => record.input)).toEqual([7])
  expect(result.records.filter((record) => record.source === 'codex').map((record) => record.input)).toEqual([10])
  expect(result.records.some((record) => record.source === 'agy')).toBe(true)
  expect(result.pending).toBe(false)
})
it('P1 返工2 1-2①：日文件已新、metadata 仍旧时重启预热，三个接口按同一份快照口径一致', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const first = rec('gpt-6-astra', 10, '2026-09-17T03:00:00Z')
    if (end.getTime() >= Date.parse('2026-09-17T04:05:00Z'))
      return [first, rec('gpt-6-astra', 20, '2026-09-17T04:02:00Z')]
    return [first]
  })
  const service = h.make()
  await service.tick()
  h.setNow('2026-09-17T04:05:00Z')
  const gate = h.armWrite((key) => key === 'metadata')
  const tick = service.tick()
  await gate.entered
  // 模拟写 metadata 前退出：存储里新日文件已经写好，metadata 还是旧的
  const crashed = new Map([...h.map].map(([key, value]) => [key, structuredClone(value)]))
  expect(crashed.get('2026-09-17').sources.codex.records.map((record) => record.input)).toEqual([10, 20])
  expect(crashed.get('metadata').dataCutoff).toBe('2026-09-17T04:00:00.000Z')
  gate.release()
  await tick

  // 只存过 09-17 这一天，最早日也就是它（重开后会去找最早日，不再拿「算过的第一天」当最早日）
  const h2 = harness({ now: '2026-09-17T04:06:00Z', entries: crashed, earliestFn: async () => '2026-09-17' })
  h2.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const first = rec('gpt-6-astra', 10, '2026-09-17T03:00:00Z')
    return [first, rec('gpt-6-astra', 20, '2026-09-17T04:02:00Z')]
  })
  const scanGate = h2.scanFn.blockNext()
  const restarted = h2.make()
  const boot = restarted.bootstrap([])
  await scanGate.started
  try {
    const calendar = await within(restarted.getCalendar({ month: '2026-09' }))
    const range = await within(restarted.getRangeRecords('2026-09-17', '2026-09-18'))
    const plan = await within(restarted.getPlanTokens('codex', { start: '2026-09-17', end: '2026-09-18' }))
    expect(calendar.ok).toBe(true)
    expect(range.ok).toBe(true)
    expect(plan.ok).toBe(true)
    // 同一份已发布快照：都截至 12:00、revision 1、只有 10
    expect(calendar.value.total).toBe(10)
    expect(calendar.value.generatedAt).toBe('2026-09-17T04:00:00.000Z')
    expect(calendar.value.revision).toBe(1)
    expect(calendar.value.days['2026-09-17'].total).toBe(10)
    expect(calendar.value.days['2026-09-17'].generatedAt).toBe('2026-09-17T04:00:00.000Z')
    expect(range.value.records.map((record) => record.input)).toEqual([10])
    expect(range.value.cutoff).toBe('2026-09-17T04:00:00.000Z')
    expect(range.value.revision).toBe(1)
    expect(plan.value.records.map((record) => record.input)).toEqual([10])
    expect(plan.value.cutoff).toBe('2026-09-17T04:00:00.000Z')
    expect(plan.value.revision).toBe(1)
  } finally {
    scanGate.release()
    await boot
  }
  const after = await restarted.getCalendar({ month: '2026-09' })
  expect(after.total).toBe(30)
  expect(after.generatedAt).toBe('2026-09-17T04:06:00.000Z')
})

it('P1 返工2 1-2①：队列任务失败时保留上一份已发布快照，不发布半写状态', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const first = rec('gpt-6-astra', 10, '2026-09-17T03:00:00Z')
    if (end.getTime() >= Date.parse('2026-09-17T04:05:00Z'))
      return [first, rec('gpt-6-astra', 20, '2026-09-17T04:02:00Z')]
    return [first]
  })
  const service = h.make()
  await service.tick()
  const initial = await service.getCalendar({ month: '2026-09' })
  expect(initial.total).toBe(10)
  h.setNow('2026-09-17T04:05:00Z')
  const originalWrite = h.storage.write.getMockImplementation()
  let failed = false
  h.storage.write.mockImplementation(async (key, value) => {
    if (!failed && key === 'metadata') {
      failed = true
      throw Error('EIO')
    }
    return originalWrite(key, value)
  })
  await expect(service.tick()).rejects.toThrow('EIO')
  expect(h.map.get('2026-09-17').sources.codex.records.map((record) => record.input)).toEqual([10, 20])
  const calendar = await service.getCalendar({ month: '2026-09' })
  const range = await service.getRangeRecords('2026-09-17', '2026-09-18')
  const plan = await service.getPlanTokens('codex', { start: '2026-09-17', end: '2026-09-18' })
  expect(calendar.total).toBe(10)
  expect(calendar.generatedAt).toBe('2026-09-17T04:00:00.000Z')
  expect(calendar.revision).toBe(initial.revision)
  expect(range.records.map((record) => record.input)).toEqual([10])
  expect(range.cutoff).toBe('2026-09-17T04:00:00.000Z')
  expect(range.revision).toBe(initial.revision)
  expect(plan.records.map((record) => record.input)).toEqual([10])
  expect(plan.cutoff).toBe('2026-09-17T04:00:00.000Z')
  expect(plan.revision).toBe(initial.revision)
})

it('P1 返工2 1-2②：跨日刷新进行中打开日历，进度回调只报计数不带半成品数据，最终快照一致', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start, end) => {
    if (id !== 'codex') return []
    const key = dayKey(start)
    if (key === '2026-09-16') return [rec('gpt-6-astra', 5, start.getTime() + 3600000)]
    const first = rec('gpt-6-astra', 10, '2026-09-17T03:00:00Z')
    if (end.getTime() >= Date.parse('2026-09-17T04:05:00Z'))
      return [first, rec('gpt-6-astra', 20, '2026-09-17T04:02:00Z')]
    return [first]
  })
  const service = h.make({ earliestFn: async () => '2026-09-16' })
  expect(await service.getEarliestDate()).toBe('2026-09-16')
  await service.tick()
  h.setNow('2026-09-17T04:05:00Z')
  const gate = h.scanFn.blockNext()
  const tick = service.tick()
  await gate.started
  const progress = vi.fn()
  const calendarRequest = service.getCalendar({ month: '2026-09', taskId: 'cal' }, progress)
  gate.release()
  await tick
  const result = await calendarRequest
  expect(result.total).toBe(35)
  expect(result.generatedAt).toBe('2026-09-17T04:05:00.000Z')
  // 进行中只报计数（不带 data）；带 data 的进度只能是已发布完整快照
  expect(progress.mock.calls.some(([event]) => event.data === undefined)).toBe(true)
  for (const [event] of progress.mock.calls) {
    if (event.data === undefined) continue
    expect(event.data.total).toBe(35)
    expect(event.data.generatedAt).toBe('2026-09-17T04:05:00.000Z')
    expect(event.data.revision).toBe(result.revision)
  }
  const last = progress.mock.calls.at(-1)[0]
  expect(last.data.total).toBe(35)
})

it('3.0.2 冷启动：两张卡各 5 期的全部往期都随预热进入快照，tick 卡住时 planHistory 全部期立即返回', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start) => {
    const timestamp = start.getTime() + 3600000
    if (id === 'claude') return [rec('claude-opus-5', 10, timestamp, { provider: 'anthropic' })]
    if (id === 'codex') return [rec('gpt-6-astra', 20, timestamp, { provider: 'openai' })]
    return []
  })
  const makeCycles = (prefix, startDay, count) => Array.from({ length: count }, (_, index) => {
    const start = `2026-08-${String(startDay + index * 5).padStart(2, '0')}`
    const end = `2026-08-${String(startDay + (index + 1) * 5).padStart(2, '0')}`
    return { id: `${prefix}-${index + 1}`, start, end, price: 20 }
  })
  const cyclesByPlan = {
    claude: makeCycles('claude', 1, 5),
    codex: makeCycles('codex', 3, 5),
  }
  const catalog = {
    list: () => ({
      plans: [
        { id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
        { id: 'codex', templateId: 'codex', name: 'Codex', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
      ],
    }),
  }
  const ledger = {
    readLedger: vi.fn(async (planId) => ({
      plan: { ...catalog.list().plans.find((plan) => plan.id === planId), cycles: structuredClone(cyclesByPlan[planId]) },
    })),
  }
  const pricing = {
    exchangeRate: 6.73,
    aliases: {},
    models: {
      'claude-opus-5': { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
      'gpt-6-astra': { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    },
  }

  const warm = h.make({ earliestFn: async () => '2026-08-01' })
  await warm.ensureRange('2026-08-01', '2026-08-29')
  h.setNow('2026-09-17T04:05:00Z')
  h.scanFn.mockClear()

  const allCycles = [...cyclesByPlan.claude, ...cyclesByPlan.codex]
  const latestCycles = [cyclesByPlan.claude.at(-1), cyclesByPlan.codex.at(-1)]
  const service = h.make({ earliestFn: async () => '2026-08-01' })
  const history = (planId) => createPlanHistory({
    ledger,
    catalog,
    statistics: service,
    pricingFn: () => pricing,
    nowFn: () => new Date('2026-09-17T04:05:00.000Z'),
  })(planId)

  const gate = h.scanFn.blockNext()
  const boot = service.bootstrap({ cycles: latestCycles, preheatCycles: allCycles })
  await gate.started
  try {
    h.reads.length = 0
    const [hc, hx] = await Promise.all([within(history('claude')), within(history('codex'))])
    expect(hc.ok).toBe(true)
    expect(hx.ok).toBe(true)
    expect(hc.value.cycles).toHaveLength(5)
    expect(hx.value.cycles).toHaveLength(5)
    expect(hc.value.cycles.every((cycle) => !cycle.pending)).toBe(true)
    expect(hx.value.cycles.every((cycle) => !cycle.pending)).toBe(true)
    expect(hc.value.cycles.map((cycle) => cycle.id)).toEqual(cyclesByPlan.claude.map((cycle) => cycle.id))
    expect(hx.value.cycles.map((cycle) => cycle.id)).toEqual(cyclesByPlan.codex.map((cycle) => cycle.id))
    expect(h.reads).toEqual([])
    expect(h.scanFn).toHaveBeenCalledTimes(1)
  } finally {
    gate.release()
    await boot
  }
})

it('3.0.2 冷启动：预热读全部周期，但 tick 后的补填仍只补每张卡最后一期，不扫历史周期', async () => {
  const h = harness({ now: '2026-09-17T04:00:00Z' })
  h.setScan(async (id, start) => [rec(id === 'codex' ? 'gpt-6-astra' : 'claude-opus-5', 10, start.getTime() + 3600000)])
  const latest = { id: 'latest', start: '2026-08-20', end: '2026-08-22', price: 20 }
  const earlier = [
    { id: 'e1', start: '2026-07-01', end: '2026-07-03', price: 20 },
    { id: 'e2', start: '2026-07-10', end: '2026-07-12', price: 20 },
  ]
  const warm = h.make({ earliestFn: async () => '2026-07-01' })
  await warm.ensureRange('2026-08-20', '2026-08-22')
  h.scanFn.mockClear()
  const service = h.make({ earliestFn: async () => '2026-07-01' })

  await service.bootstrap({ cycles: [latest], preheatCycles: [...earlier, latest] })

  const scannedStartDays = h.scanFn.mock.calls.map(([, start]) => dayKey(start))
  expect(scannedStartDays.length).toBeGreaterThan(0)
  expect(scannedStartDays.every((key) => key >= '2026-09-01')).toBe(true)
})



it('预热同批一项读盘 EIO + 另一项慢读：不提前退出，迟到旧读不会覆盖之后补算的结果', async () => {
  const entries = new Map()
  const oldFailed = {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    date: '2026-11-18',
    cutoff: '2026-11-18T04:00:00.000Z',
    revision: 1,
    sources: {
      claude: { status: 'missing', records: [], cutoff: '2026-11-18T04:00:00.000Z', complete: false },
      codex: { status: 'failed', reason: 'EIO', records: [], cutoff: '2026-11-18T04:00:00.000Z', complete: false },
      dsh: { status: 'missing', records: [], cutoff: '2026-11-18T04:00:00.000Z', complete: false },
    },
  }
  entries.set('2026-11-18', oldFailed)
  entries.set('metadata', {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision: 1,
    discovered: true,
    earliestDate: '2026-11-17',
    dataCutoff: '2026-11-18T04:00:00.000Z',
    lastRunAt: '2026-11-18T04:00:00.000Z',
    openDays: [],
  })
  let releaseSlow
  const slowGate = new Promise((resolve) => { releaseSlow = resolve })
  let markSlowStarted
  const slowStarted = new Promise((resolve) => { markSlowStarted = resolve })
  let failNov17 = true
  const storage = {
    read: async (key) => {
      if (key === '2026-11-17' && failNov17) {
        failNov17 = false
        throw Object.assign(new Error('io failed'), { code: 'EIO' })
      }
      if (key === '2026-11-18') {
        markSlowStarted()
        await slowGate
      }
      return entries.get(key) ? structuredClone(entries.get(key)) : null
    },
    write: async (key, value) => { entries.set(key, structuredClone(value)) },
    list: async () => [...entries.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)),
  }
  const now = new Date('2026-11-18T04:00:00Z')
  const scanFn = vi.fn(async (id, start) => {
    if (id !== 'codex') return []
    return [rec('gpt-6-astra', 20_000_000, start.getTime() + 3600000)]
  })
  const service = createSharedUsageStatistics({
    storage,
    scanFn,
    sourceStatusFn: async () => 'present',
    earliestFn: async () => '2026-11-17',
    legacyReadFn: async () => null,
    nowFn: () => new Date(now.getTime()),
  })
  const boot = service.bootstrap({
    cycles: [],
    preheatCycles: [{ id: 'c1', start: '2026-11-17', end: '2026-11-19', price: 20 }],
  })
  await slowStarted
  let outcome = null
  boot.then(() => { outcome = 'resolved' }, () => { outcome = 'rejected' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  // 同批还有慢读没回来，预热任务不能先结束（旧实现 Promise.all 首次 EIO 就抛出，会提前退出）
  expect(outcome).toBeNull()
  releaseSlow()
  await expect(boot).resolves.toBeTruthy()

  await service.ensureRange('2026-11-18', '2026-11-19', { cutoff: now, force: true })
  await new Promise((resolve) => setImmediate(resolve))
  const range = await service.getRangeRecords('2026-11-18', '2026-11-19')
  expect(range.records.filter((record) => record.source === 'codex').map((record) => record.input)).toEqual([20_000_000])
  expect(entries.get('2026-11-18').sources.codex.status).toBe('ready')
  expect(entries.get('2026-11-18').sources.codex.records[0].input).toBe(20_000_000)
})


it('预热某天读盘 EIO 时 bootstrap 仍完成并照常 tick，之后日历能拿到数据，告警只记稳定错误码', async () => {
  const entries = new Map()
  entries.set('metadata', {
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision: 1,
    discovered: true,
    earliestDate: '2026-11-17',
    dataCutoff: '2026-11-17T16:00:00.000Z',
    lastRunAt: '2026-01-01T00:00:00.000Z',
    openDays: [],
  })
  const storage = {
    read: async (key) => {
      if (key === '2026-07-05') {
        throw Object.assign(new Error('io failed at /secret/fake/home/day.json'), { code: 'EIO' })
      }
      return entries.get(key) ? structuredClone(entries.get(key)) : null
    },
    write: async (key, value) => { entries.set(key, structuredClone(value)) },
    list: async () => [...entries.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)),
  }
  const now = new Date('2026-11-18T04:00:00Z')
  const scanFn = vi.fn(async (id, start) => {
    if (id !== 'codex') return []
    return [rec('gpt-6-astra', 20_000_000, start.getTime() + 3600000)]
  })
  const service = createSharedUsageStatistics({
    storage,
    scanFn,
    sourceStatusFn: async (id) => (id === 'codex' ? 'present' : 'missing'),
    earliestFn: async () => '2026-11-17',
    legacyReadFn: async () => null,
    nowFn: () => new Date(now.getTime()),
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const state = await service.bootstrap({
      cycles: [],
      preheatCycles: [{ id: 'c1', start: '2026-07-05', end: '2026-07-07', price: 20 }],
    })
    expect(state).toMatchObject({ lastRunAt: now.toISOString() })
    expect(entries.get('metadata').lastRunAt).toBe(now.toISOString())
    expect(scanFn).toHaveBeenCalled()
    const logged = warn.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(logged).toContain('EIO')
    expect(logged).not.toContain('/secret/fake/home')
    expect(logged).not.toContain('io failed')

    const calendar = await service.getCalendar({ month: '2026-11' })
    expect(calendar.days['2026-11-18']).toMatchObject({ status: 'ready', total: 20_000_000 })
  } finally {
    warn.mockRestore()
  }
})
