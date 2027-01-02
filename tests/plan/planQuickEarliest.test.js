// @vitest-environment node
/** 「这张卡最早用到哪天」不能拖住页面：等一小会儿就先给上次知道的，后台接着算。 @module tests/plan/planQuickEarliest */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createQuickEarliest } = require('../../electron/services/plan/planQuickEarliest')
const { createPlanStoreService } = require('../../electron/services/plan/planStoreService')

/** 手动放行的一次计算 */
function deferred() {
  const job = {}
  job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject })
  return job
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('最早用量日：先给知道的', () => {
  it('一会儿就算好：直接给，不额外叫页面重读', async () => {
    const onLate = vi.fn()
    const quick = createQuickEarliest(async () => '2026-08-06', { waitMs: 150, onLate })
    expect(await quick('claude')).toBe('2026-08-06')
    await vi.advanceTimersByTimeAsync(1000)
    expect(onLate).not.toHaveBeenCalled()
  })

  it('等不到就先回「不知道」；同时来几次只算一份；算出来叫一声，再问就有了', async () => {
    const job = deferred()
    const earliestFn = vi.fn(() => job.promise)
    const onLate = vi.fn()
    const quick = createQuickEarliest(earliestFn, { waitMs: 150, onLate })
    const first = quick('claude')
    const second = quick('claude')
    await vi.advanceTimersByTimeAsync(150)
    expect(await first).toBeNull()
    expect(await second).toBeNull()
    expect(earliestFn).toHaveBeenCalledTimes(1)
    expect(onLate).not.toHaveBeenCalled()
    job.resolve('2026-08-06')
    await vi.advanceTimersByTimeAsync(0)
    expect(onLate).toHaveBeenCalledTimes(1)
    earliestFn.mockImplementation(async () => '2026-08-06')
    expect(await quick('claude')).toBe('2026-08-06')
  })

  it('后来又慢了：先给上次知道的；算出来没变就不叫页面重读', async () => {
    const onLate = vi.fn()
    const earliestFn = vi.fn(async () => '2026-08-06')
    const quick = createQuickEarliest(earliestFn, { waitMs: 150, onLate })
    await quick('claude')
    const job = deferred()
    earliestFn.mockImplementation(() => job.promise)
    const slow = quick('claude')
    await vi.advanceTimersByTimeAsync(150)
    expect(await slow).toBe('2026-08-06')
    job.resolve('2026-08-06')
    await vi.advanceTimersByTimeAsync(0)
    expect(onLate).not.toHaveBeenCalled()
  })

  it('历史还没算完（undefined）：用上次知道的；真的没有用量（null）：就是没有', async () => {
    const earliestFn = vi.fn(async () => undefined)
    const quick = createQuickEarliest(earliestFn, { waitMs: 150 })
    expect(await quick('p-google001')).toBeNull()
    earliestFn.mockResolvedValue('2026-10-10')
    expect(await quick('p-google001')).toBe('2026-10-10')
    earliestFn.mockResolvedValue(undefined)
    expect(await quick('p-google001')).toBe('2026-10-10')
    earliestFn.mockResolvedValue(null)
    expect(await quick('p-google001')).toBeNull()
  })

  it('还没找过一遍的卡说得出「还在找」；找完是没有、或者找不成，也叫页面重读一次，不来回叫', async () => {
    for (const settle of [(job) => job.resolve(null), (job) => job.reject(new Error('读不了'))]) {
      const jobs = []
      const onLate = vi.fn()
      const quick = createQuickEarliest(() => { const job = deferred(); jobs.push(job); return job.promise }, { waitMs: 150, onLate })
      expect(quick.searching('claude')).toBe(true)
      for (const times of [1, 1]) {
        const asked = quick('claude')
        await vi.advanceTimersByTimeAsync(150)
        expect(await asked).toBeNull()
        settle(jobs.at(-1))
        await vi.advanceTimersByTimeAsync(0)
        expect(onLate).toHaveBeenCalledTimes(times)
        expect(quick.searching('claude')).toBe(false)
      }
      expect(quick.searching('codex')).toBe(true)
    }
    // 历史还没算完、现在说不准：还算在找
    const quick = createQuickEarliest(async () => undefined, { waitMs: 150 })
    await quick('p-google001')
    expect(quick.searching('p-google001')).toBe(true)
  })

  it('各张卡各算各的；算不出照样报错，下次重新算', async () => {
    const earliestFn = vi.fn(async (id) => { if (id === 'codex') throw new Error('读不了'); return '2026-08-06' })
    const quick = createQuickEarliest(earliestFn, { waitMs: 150 })
    await expect(quick('codex')).rejects.toThrow('读不了')
    expect(await quick('claude')).toBe('2026-08-06')
    earliestFn.mockResolvedValue('2026-09-01')
    expect(await quick('codex')).toBe('2026-09-01')
  })

  it('超时以后才失败：没人在等了，也不冒出没人管的报错', async () => {
    const job = deferred()
    const quick = createQuickEarliest(() => job.promise, { waitMs: 150 })
    const slow = quick('claude')
    await vi.advanceTimersByTimeAsync(150)
    expect(await slow).toBeNull()
    job.reject(new Error('读不了'))
    await vi.advanceTimersByTimeAsync(0)
  })
})

it('启动时读账本里已有的周期：不找最早日、不等历史，到期的照样续上', async () => {
  const earliestFn = vi.fn(() => new Promise(() => {}))
  const first = { id: '2026-09-13:2026-10-13:0', start: '2026-09-13', end: '2026-10-13', price: 100 }
  const data = { planLedgerV1: { schemaVersion: 1, plans: { claude: { price: 100, billingDay: 13, autoRenew: true, stopped: false, version: 1, cycles: [first] } } } }
  const service = createPlanStoreService({
    store: { get: (key) => structuredClone(data[key]), set: async (key, value) => { data[key] = structuredClone(value) } },
    earliestFn,
    nowFn: () => new Date('2026-10-20T04:00:00Z'),
  })
  const { plan } = await service.readStored('claude')
  expect(plan.cycles.map((cycle) => cycle.start)).toEqual(['2026-09-13', '2026-10-13'])
  expect(earliestFn).not.toHaveBeenCalled()
})
