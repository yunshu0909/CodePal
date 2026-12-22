/* @vitest-environment node */
/**
 * 扫描子进程自己没了（崩了、被系统收走）：记录没坏，不能存成「读不出」，也不能当成「找完了」。
 * @module tests/sharedUsage/interruptedScan
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics, dayKey, SEMANTICS } = require('../../electron/services/sharedUsageStatistics')
const { createUsageScanWorkerRunner } = require('../../electron/services/usageScanWorkerClient')
const { createDshWorkerRunner } = require('../../electron/services/dshUsageWorkerClient')

const rec = (day, input) => ({ timestamp: new Date(`${day}T03:00:00Z`), model: 'claude-opus-5', project: 'p', input, output: 0, cacheRead: 0, cacheCreate: 0, messageId: `m-${day}` })
const gone = () => Object.assign(new Error('USAGE_SCAN_WORKER_UNAVAILABLE'), { code: 'USAGE_SCAN_WORKER_UNAVAILABLE', interrupted: true })

function storageOf(entries) {
  return {
    read: async (key) => structuredClone(entries.get(key) || null),
    write: async (key, value) => { entries.set(key, structuredClone(value)) },
    list: async () => [...entries.keys()].filter((key) => key !== 'metadata'),
  }
}
/** claude 每天 10、codex 每天 5；h.fails(来源, 天) 为真时扫描子进程没了 */
function setup({ now = '2026-09-17T04:00:00Z', earliest = '2026-09-01' } = {}) {
  let instant = new Date(now)
  const entries = new Map()
  const h = { entries, scanned: [], fails: () => false, go: (time) => { instant = new Date(time) } }
  h.make = () => createSharedUsageStatistics({
    storage: storageOf(entries),
    scanFn: async (id, start) => {
      const day = dayKey(start)
      h.scanned.push(`${id} ${day}`)
      if (h.fails(id, day)) throw gone()
      if (id === 'dsh') return []
      return [rec(day, id === 'claude' ? 10 : 5)]
    },
    sourceStatusFn: async () => 'present',
    earliestFn: async () => earliest,
    legacyReadFn: async () => null,
    nowFn: () => instant,
  })
  h.service = h.make()
  h.times = (id, day) => h.scanned.filter((one) => one === `${id} ${day}`).length
  return h
}
const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {})

afterEach(() => vi.restoreAllMocks())

describe('算某一天时子进程没了', () => {
  it('没了一次：马上再算一遍，存下的是完整的；别家不重算', async () => {
    const h = setup()
    let left = 1
    h.fails = (id) => id === 'claude' && left-- > 0
    await h.service.ensureRange('2026-09-15', '2026-09-16')
    expect(h.entries.get('2026-09-15').sources.claude).toMatchObject({ status: 'ready', complete: true, records: [{ input: 10 }] })
    expect([h.times('claude', '2026-09-15'), h.times('codex', '2026-09-15')]).toEqual([2, 1])
  })

  it('一直没了：盘上原来那份不动；页面照实说这家没读到；重开以后补齐', async () => {
    const h = setup({ now: '2026-09-16T15:58:00Z' })
    await h.service.tick()
    const before = structuredClone(h.entries.get('2026-09-16'))
    h.fails = (id) => id === 'claude'
    h.go('2026-09-16T16:03:00Z')
    await h.service.tick()
    expect(h.entries.get('2026-09-16')).toEqual(before)
    expect(h.entries.has('2026-09-17')).toBe(false)
    expect(h.entries.get('metadata').openDays.sort()).toEqual(['2026-09-16', '2026-09-17'])
    const shown = (await h.service.getCalendar({ month: '2026-09' })).days['2026-09-16']
    expect(shown).toMatchObject({ status: 'ready', total: 5, failedSources: [{ id: 'claude', code: 'USAGE_SCAN_WORKER_UNAVAILABLE' }] })

    h.fails = () => false
    h.go('2026-09-17T04:00:00Z')
    await h.make().tick()
    for (const id of ['claude', 'codex']) expect(h.entries.get('2026-09-16').sources[id]).toMatchObject({ status: 'ready', complete: true })
    expect(h.entries.get('metadata').openDays).toEqual(['2026-09-17'])
  })

  it('没关应用、下次刷新又好了：一样补齐，只重算没成的那家', async () => {
    const h = setup()
    h.fails = (id) => id === 'claude'
    await h.service.ensureRange('2026-09-15', '2026-09-16')
    expect(h.entries.has('2026-09-15')).toBe(false)
    h.fails = () => false
    await h.service.tick()
    expect(h.entries.get('2026-09-15').sources.claude).toMatchObject({ status: 'ready', complete: true, records: [{ input: 10 }] })
    expect(h.times('codex', '2026-09-15')).toBe(1)
  })

  it('刷新时碰上：剩下的旧日子留到下次，今天照刷；一直不成的那天不挡着别的', async () => {
    const h = setup({ now: '2026-09-15T04:00:00Z' })
    await h.service.tick()
    h.go('2026-09-16T04:00:00Z')
    h.fails = (id, day) => id === 'claude' && day === '2026-09-15'
    await h.service.tick()
    h.go('2026-09-17T04:00:00Z')
    h.scanned.length = 0
    await h.service.tick()
    expect(h.scanned.some((one) => one.endsWith('2026-09-16'))).toBe(false)
    expect(h.entries.get('2026-09-17').sources.claude).toMatchObject({ status: 'ready', records: [{ input: 10 }] })
    // 9 月 15 日还是不成：先把 16 日封好
    await h.service.tick()
    expect(h.entries.get('2026-09-16').sources.claude).toMatchObject({ status: 'ready', complete: true })
    h.fails = () => false
    await h.service.tick()
    expect(h.entries.get('2026-09-15').sources.claude).toMatchObject({ status: 'ready', complete: true })
    expect(h.entries.get('metadata').openDays).toEqual(['2026-09-17'])
  })
})

describe('一扫就没的时候不能没完没了地扫', () => {
  it('后台补往期：试两次就停、只告警一次；下次再要从那天接着补', async () => {
    const h = setup({ earliest: '2026-07-01' })
    const warn = quiet()
    await h.service.bootstrap([])
    h.scanned.length = 0
    h.fails = (id, day) => id === 'claude' && day <= '2026-08-31'
    await h.service.fillHistory()
    expect(h.scanned.filter((one) => one.startsWith('claude'))).toHaveLength(2)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('USAGE_SCAN_INTERRUPTED')
    h.fails = () => false
    await h.service.fillHistory()
    // 没成的那一天归五分钟刷新补
    await h.service.tick()
    for (const day of ['2026-07-01', '2026-08-25', '2026-08-30', '2026-08-31']) expect(h.entries.get(day).sources.claude).toMatchObject({ status: 'ready', complete: true })
  })

  it('页面要一个月：只有头一天试两次，以后每天一次', async () => {
    const h = setup()
    h.fails = (id) => id === 'claude'
    await h.service.ensureRange('2026-09-01', '2026-09-11')
    expect(h.scanned.filter((one) => one.startsWith('claude'))).toHaveLength(11)
    h.scanned.length = 0
    // 页面再要：显示已有的，不重扫
    await h.service.ensureRange('2026-09-01', '2026-09-11')
    expect(h.scanned).toEqual([])
  })
})

describe('找最早日时子进程没了', () => {
  /** Claude 从 7 月 20 日、Codex 从 9 月 3 日有记录；h.earliest 可以换掉某一家怎么答 */
  function finder() {
    const entries = new Map()
    const executor = vi.fn(async ({ source, start }) => (source === 'codex' && dayKey(start) >= '2026-09-03' ? [rec(dayKey(start), 5)] : []))
    executor.releaseWindow = vi.fn()
    const h = { entries, executor, earliest: {} }
    executor.earliest = vi.fn(async ({ source }) => (h.earliest[source] || (() => ({ claude: '2026-07-20', codex: '2026-09-03' }[source] ?? null)))())
    h.make = (extra) => createSharedUsageStatistics({
      storage: storageOf(entries),
      scanExecutor: executor,
      sourceStatusFn: async (id) => (id === 'dsh' ? 'missing' : 'present'),
      legacyReadFn: async () => null,
      homeDir: '/nonexistent-home',
      env: {},
      nowFn: () => new Date('2026-09-17T04:00:00Z'),
      ...extra,
    })
    return h
  }
  const dead = async () => { throw gone() }

  it.each([['claude', '2026-09-03'], ['codex', '2026-07-20']])('%s 没找成：先用找到的，不记成「找完了」；重开再找，找到更早的', async (id, known) => {
    const h = finder()
    h.earliest[id] = dead
    await h.make().bootstrap([])
    expect(h.entries.get('metadata')).toMatchObject({ earliestDate: known, earliestProbed: false, discovered: false })

    h.earliest[id] = async () => '2026-06-08'
    await h.make().bootstrap([])
    expect(h.entries.get('metadata')).toMatchObject({ earliestDate: '2026-06-08', discovered: true })
    expect(h.entries.get('metadata').earliestProbed).toBeUndefined()
  })

  it('以前已经找过、升级后再看一遍时没了一次：也不算看完', async () => {
    const h = finder()
    h.entries.set('metadata', { schemaVersion: 1, semantics: SEMANTICS, revision: 3, dataCutoff: null, lastRunAt: null, earliestDate: '2026-09-03', discovered: true, openDays: [] })
    h.earliest.claude = dead
    const service = h.make({ extraSources: { agy: { status: async () => 'missing', scan: async () => [], earliest: async () => null } } })
    await service.bootstrap([])
    expect(h.entries.get('metadata')).toMatchObject({ earliestDate: '2026-09-03', discovered: false })
    h.earliest = {}
    expect(await service.getEarliestDate()).toBe('2026-07-20')
  })

  it('没找成以后翻月份不等它：后台接着找，找到更早的再通知', async () => {
    const h = finder()
    h.earliest.claude = dead
    const service = h.make()
    await service.getEarliestDate()
    let found
    h.earliest.claude = () => new Promise((resolve) => { found = () => resolve('2026-07-20') })
    const heard = vi.fn()
    service.subscribe(heard)
    expect(await service.getCalendar({ month: '2026-09' })).toMatchObject({ earliestDate: '2026-09-03', loading: false })
    heard.mockClear()
    found()
    await vi.waitFor(() => expect(heard).toHaveBeenCalled())
    expect(await service.getEarliestDate()).toBe('2026-07-20')
  })

  it('套餐问最早用到哪天：没找成又什么都不知道时说不准，不记住；再问就有', async () => {
    const h = finder()
    h.earliest.claude = dead
    const service = h.make()
    expect(await service.getSourceEarliestDate('claude')).toBeUndefined()
    h.earliest = {}
    expect(await service.getSourceEarliestDate('claude')).toBe('2026-07-20')
    const calls = h.executor.earliest.mock.calls.length
    expect(await service.getSourceEarliestDate('claude')).toBe('2026-07-20')
    expect(h.executor.earliest.mock.calls.length).toBe(calls)
  })

  it('目录一直读不出的不算没找成：照旧当没有，不会一直说「还在统计」', async () => {
    const h = finder()
    h.earliest.claude = async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) }
    const service = h.make()
    expect(await service.getSourceEarliestDate('claude')).toBeNull()
    await service.bootstrap([])
    expect(h.entries.get('metadata')).toMatchObject({ earliestDate: '2026-09-03', discovered: true })
  })

  it('太久没回话、找到一半退出应用，也不记成「找完了」', async () => {
    for (const error of [{ code: 'USAGE_SCAN_WORKER_TIMEOUT' }, { disposed: true }]) {
      const h = finder()
      h.earliest.claude = async () => { throw Object.assign(new Error('x'), error) }
      await h.make().bootstrap([])
      expect(h.entries.get('metadata')).toMatchObject({ earliestDate: '2026-09-03', earliestProbed: false, discovered: false })
    }
  })
})

describe('两个客户端都分得清是子进程没了', () => {
  function fakeChild() {
    const handlers = {}
    return {
      on: (event, fn) => { (handlers[event] ||= []).push(fn) },
      emit: (event, value) => (handlers[event] || []).forEach((fn) => fn(value)),
      postMessage: vi.fn(),
      kill: vi.fn(),
    }
  }
  const range = [new Date('2026-09-16T16:00:00Z'), new Date('2026-09-17T16:00:00Z')]
  const CLIENTS = {
    'Claude / Codex 等': (forkFn, timeoutMs) => {
      const run = createUsageScanWorkerRunner({ forkFn, timeoutMs, logger: { warn: vi.fn() } })
      return { ask: () => run({ source: 'claude', start: range[0], end: range[1], homeDir: '/home/u' }), dispose: run.dispose }
    },
    DSH: (forkFn, timeoutMs) => {
      const run = createDshWorkerRunner({ homeDir: '/home/u', forkFn, timeoutMs, logger: { warn: vi.fn() } })
      return { ask: () => run(...range, { strictScan: true }), dispose: run.dispose }
    },
  }

  describe.each(Object.entries(CLIENTS))('%s', (_, create) => {
    it('扫到一半退出、起不来、消息发不出去，都标明是子进程没了；下一次换新的', async () => {
      const children = [fakeChild(), fakeChild(), fakeChild()]
      children[1].postMessage.mockImplementation(() => { throw new Error('管道断了') })
      const forks = [() => children[0], () => { throw new Error('起不来') }, () => children[1], () => children[2]]
      const forkFn = vi.fn(() => forks.shift()())
      const { ask } = create(forkFn)
      const first = ask()
      children[0].emit('exit', 1)
      for (const failed of [first, ask(), ask()]) await expect(failed).rejects.toMatchObject({ interrupted: true })
      const last = ask()
      children[2].emit('message', { id: children[2].postMessage.mock.calls[0][0].id, ok: true, records: [] })
      expect(await last).toEqual([])
      expect(forkFn).toHaveBeenCalledTimes(4)
      expect(children[1].kill).toHaveBeenCalled()
    })

    it('太久没回话、记录读不出，都不算子进程没了', async () => {
      const child = fakeChild()
      const slow = create(() => child, 5)
      const error = await slow.ask().catch((reason) => reason)
      expect(error).toBeInstanceOf(Error)
      expect(error.interrupted).toBeUndefined()
      const other = fakeChild()
      const reading = create(() => other).ask()
      other.emit('message', { id: other.postMessage.mock.calls[0][0].id, ok: false, error: { code: 'EACCES', message: 'EACCES' } })
      expect((await reading.catch((reason) => reason)).interrupted).toBeUndefined()
    })

    it('太久没回话被换掉的旧子进程晚到的退出，不误伤新的请求', async () => {
      const children = [fakeChild(), fakeChild()]
      const left = [...children]
      const { ask } = create(() => left.shift(), 40)
      await ask().catch(() => {})
      const next = ask()
      children[0].emit('exit', null)
      children[1].emit('message', { id: children[1].postMessage.mock.calls[0][0].id, ok: true, records: [] })
      expect(await next).toEqual([])
      // 新的那个还接着用
      const again = ask()
      children[1].emit('message', { id: children[1].postMessage.mock.calls[1][0].id, ok: true, records: [] })
      expect(await again).toEqual([])
    })
  })
})
