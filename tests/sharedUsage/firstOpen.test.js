/* @vitest-environment node */
/**
 * 第一次打开：今天的数先出来，这个月和往期在后面补，谁也不挡谁。
 * @module tests/sharedUsage/firstOpen
 */
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics, dayKey, nextDay } = require('../../electron/services/sharedUsageStatistics')
const { createUnassignedQuery } = require('../../electron/services/plan/planUsageService')
const { createDshWorkerRunner } = require('../../electron/services/dshUsageWorkerClient')

const NOW = '2026-09-17T04:00:00Z' // 北京 09-17 中午
const rec = (day, input, extra = {}) => ({ timestamp: new Date(`${day}T03:00:00Z`), model: 'gpt-6-astra', provider: 'openai', project: 'p', input, output: 1, cacheRead: 2, cacheCreate: 3, ...extra })
const flush = () => new Promise((resolve) => setImmediate(resolve))
const settle = async (times = 12) => { for (let i = 0; i < times; i += 1) await flush() }
function gate() {
  let open
  const opened = new Promise((resolve) => { open = resolve })
  return { opened, open }
}

/** 每天 codex 都有一条；scan 可以按「来源 + 天」卡住 */
function setup({ earliest = '2026-07-20', now = NOW, entries = new Map(), stuck = {}, ...extra } = {}) {
  let instant = new Date(now)
  const scanned = []
  const scanFn = vi.fn(async (id, start) => {
    const day = dayKey(start)
    if (id === 'codex') scanned.push(day)
    if (stuck.scan) await stuck.scan(id, day)
    return id === 'codex' && day >= earliest ? [rec(day, 10), rec(day, 5)] : []
  })
  const storage = {
    read: vi.fn(async (key) => structuredClone(entries.get(key) || null)),
    write: vi.fn(async (key, value) => { entries.set(key, structuredClone(value)) }),
    list: vi.fn(async () => [...entries.keys()].filter((key) => key !== 'metadata')),
  }
  const earliestFn = vi.fn(async () => { if (stuck.earliest) await stuck.earliest; return earliest })
  const make = () => createSharedUsageStatistics({ storage, scanFn, sourceStatusFn: async () => 'present', earliestFn, legacyReadFn: async () => null, nowFn: () => instant, ...extra })
  return { service: make(), make, entries, scanned, scanFn, storage, earliestFn, setNow: (value) => { instant = new Date(value) } }
}
const daysBetween = (start, end) => { const keys = []; for (let key = start; key < end; key = nextDay(key)) keys.push(key); return keys }

describe('今天先出来', () => {
  it('最早日还没找到，进度里就带上今天和前 7 天已经算好的；整月结果仍等齐了再给', async () => {
    const finding = gate()
    const h = setup({ stuck: { earliest: finding.opened } })
    const events = []
    const boot = h.service.bootstrap([])
    let calendar = null
    const asked = h.service.getCalendar({ month: '2026-09', taskId: 't' }, (event) => events.push(event)).then((value) => { calendar = value })
    await settle(40)
    // 今天第一个算，前 7 天跟着；最早日还卡着
    expect(h.scanned[0]).toBe('2026-09-17')
    expect(calendar).toBeNull()
    const last = events.at(-1)
    expect(last.data).toBeUndefined()
    expect(last.recent.today).toBe('2026-09-17')
    expect(Object.keys(last.recent.days).sort()).toEqual(daysBetween('2026-09-10', '2026-09-18'))
    expect(last.recent.days['2026-09-17']).toMatchObject({ status: 'ready', total: 27, sources: { codex: { total: 27 } } })
    // 还不知道最早日：这个月按 1 号到今天数
    expect(last).toMatchObject({ taskId: 't', processedDays: 8, totalDays: 17 })
    finding.open()
    await asked
    await boot
    expect(Object.keys(calendar.days)).toHaveLength(17)
    expect(calendar).toMatchObject({ earliestDate: '2026-07-20', total: 17 * 27, loading: false })
  })

  it('整月早就存着、直接给了：后来找到更早的一天，通知页面重读，才能往前翻月份', async () => {
    const h = setup()
    await h.service.ensureRange('2026-09-01', '2026-09-18')
    const finding = gate()
    const restarted = setup({ entries: h.entries, stuck: { earliest: finding.opened } })
    await restarted.service.ensureRange('2026-09-17', '2026-09-18')
    const boot = restarted.service.bootstrap([{ start: '2026-09-01', end: '2026-10-01' }])
    await settle(30)
    expect((await restarted.service.getCalendar({ month: '2026-09' })).earliestDate).toBe('2026-09-01')
    const heard = []
    restarted.service.subscribe((event) => heard.push(event.kind))
    finding.open()
    await boot
    expect(heard).toEqual([undefined])
    expect((await restarted.service.getCalendar({ month: '2026-09' })).earliestDate).toBe('2026-07-20')
  })

  it('一条用量都还没见到：可能是刚装上，整月等找完最早日再说，不写一堆空日子', async () => {
    const finding = gate()
    const h = setup({ earliest: null, stuck: { earliest: finding.opened } })
    h.scanFn.mockImplementation(async () => [])
    const boot = h.service.bootstrap([])
    let calendar = null
    const asked = h.service.getCalendar({ month: '2026-09' }).then((value) => { calendar = value })
    await settle(40)
    expect(calendar).toBeNull()
    finding.open()
    await asked
    await boot
    expect(calendar).toMatchObject({ earliestDate: null, days: {} })
    expect([...h.entries.keys()].sort()).toEqual(['2026-09-17', 'metadata'])
  })

  it('先算今天、最近几天和每张卡这一期；整月、「没算进订阅」、往期都排在它们后面，不插队', async () => {
    const today = gate()
    const h = setup({ stuck: { scan: (id, day) => (day === '2026-09-17' ? today.opened : undefined) } })
    // 两张卡：离得近的那期要补的天数少，先出
    const boot = h.service.bootstrap([{ start: '2026-09-05', end: '2026-10-05' }, { start: '2026-09-08', end: '2026-10-08' }])
    await settle(10)
    // 页面一打开就都来要，往期也开始要了
    const month = h.service.getCalendar({ month: '2026-09' })
    const unassigned = createUnassignedQuery({ statistics: h.service, catalog: { list: () => ({ plans: [], payg: [] }) }, pricingFn: () => ({ models: {}, aliases: {} }) })
    const loose = unassigned({ start: '2026-09-01', end: '2026-10-01' })
    void h.service.getRangeRecords('2026-08-20', '2026-09-01', { wait: false })
    await settle(10)
    today.open()
    expect(Object.keys((await month).days)).toHaveLength(17)
    expect((await loose).unassigned[0].tokens).toBe(17 * 27)
    await boot
    await settle(200)
    expect(h.scanned.slice(0, 17)).toEqual(['2026-09-17', ...daysBetween('2026-09-10', '2026-09-17'), ...daysBetween('2026-09-08', '2026-09-10'), ...daysBetween('2026-09-05', '2026-09-08'), ...daysBetween('2026-09-01', '2026-09-05')])
    expect(h.scanned.slice(17).sort()).toEqual(daysBetween('2026-08-20', '2026-09-01'))
  })

  it('启动没成也不能让整月一直等着', async () => {
    const h = setup()
    const write = h.storage.write.getMockImplementation()
    h.storage.write.mockImplementationOnce(async () => { throw Object.assign(new Error('满了'), { code: 'ENOSPC' }) })
    await expect(h.service.bootstrap([])).rejects.toThrow('满了')
    h.storage.write.mockImplementation(write)
    expect(Object.keys((await h.service.getCalendar({ month: '2026-09' })).days)).toHaveLength(17)
  })

  it('翻以前的月份时，进度不带今天', async () => {
    const h = setup()
    const events = []
    await h.service.getCalendar({ month: '2026-08', taskId: 'old' }, (event) => events.push(event))
    expect(events.length).toBeGreaterThan(1)
    expect(events.every((event) => event.recent === undefined)).toBe(true)
  })

  it('今天先算过，也不会把今天当成最早的一天；没找完就退出，下次接着找', async () => {
    const finding = gate()
    const stuck = { earliest: finding.opened }
    const h = setup({ stuck })
    await h.service.tick()
    expect(h.entries.get('metadata').earliestDate).toBe('2026-09-17')
    stuck.earliest = null
    // 重开：上次没找完
    const again = h.make()
    expect(await again.getEarliestDate()).toBe('2026-07-20')
    expect(h.earliestFn).toHaveBeenCalledTimes(1)
    finding.open()
  })

  it('打开过的：整月都存着就直接给，不等找最早日', async () => {
    const h = setup()
    await h.service.ensureRange('2026-09-01', '2026-09-18')
    const finding = gate()
    const restarted = setup({ entries: h.entries, stuck: { earliest: finding.opened } })
    await restarted.service.ensureRange('2026-09-17', '2026-09-18')
    void restarted.service.bootstrap([{ start: '2026-09-01', end: '2026-10-01' }])
    await settle(30)
    const calendar = await Promise.race([restarted.service.getCalendar({ month: '2026-09' }), settle(5).then(() => '还在等')])
    expect(calendar.total).toBe(17 * 27)
    finding.open()
  })
})

describe('往期后台补，不挡别人', () => {
  it('往期还没算过：马上回「还在算」，后台从近到远补，补完一段通知一次，全补完再通知一次', async () => {
    const h = setup()
    await h.service.bootstrap([])
    h.scanned.length = 0
    const heard = []
    h.service.subscribe((event) => heard.push(event.kind || '变了'))
    const past = () => h.service.getRangeRecords('2026-08-01', '2026-09-01', { wait: false })
    expect(await past()).toMatchObject({ pending: true, records: [], failedSources: [], legacyDays: [], presentSources: [] })
    await settle(200)
    expect(h.scanned.slice(0, 7).sort()).toEqual(daysBetween('2026-08-25', '2026-09-01'))
    expect([...h.scanned].sort()).toEqual(daysBetween('2026-08-01', '2026-09-01'))
    expect(heard).toEqual([...Array(5).fill('history'), '变了'])
    const done = await past()
    expect(done.pending).toBe(false)
    expect(done.records.reduce((sum, row) => sum + row.input, 0)).toBe(31 * 15)
  })

  it('后台正在补时来了别的请求：插在两小段中间，不用等全部补完', async () => {
    const blocked = gate()
    const h = setup({ stuck: { scan: (id, day) => (day === '2026-08-25' ? blocked.opened : undefined) } })
    await h.service.bootstrap([])
    h.scanned.length = 0
    await h.service.getRangeRecords('2026-07-20', '2026-09-01', { wait: false })
    await settle(20)
    const urgent = h.service.getRangeRecords('2026-07-20', '2026-07-22')
    blocked.open()
    const result = await urgent
    expect(result.records.reduce((sum, row) => sum + row.input, 0)).toBe(2 * 15)
    // 第一小段（7 天）之后就轮到它，后面的几小段还没做
    expect(h.scanned.slice(0, 9).sort()).toEqual(['2026-07-20', '2026-07-21', ...daysBetween('2026-08-25', '2026-09-01')])
    await settle(200)
    expect(new Set(h.scanned)).toEqual(new Set(daysBetween('2026-07-20', '2026-09-01')))
    expect(h.scanned).toHaveLength(43)
  })

  it('打开以后把更早的日子也补上，存过的不重算；都存过了就什么都不做', async () => {
    const h = setup({ earliest: '2026-08-20' })
    await h.service.bootstrap([{ start: '2026-08-28', end: '2026-09-28' }])
    h.scanned.length = 0
    await h.service.fillHistory()
    expect([...h.scanned].sort()).toEqual(daysBetween('2026-08-20', '2026-08-28'))
    expect(h.scanned[0] >= '2026-08-21').toBe(true)
    h.scanned.length = 0
    const again = h.make()
    await again.bootstrap([])
    await again.fillHistory()
    expect(h.scanned).toEqual([])
    // 一条记录都没有的新用户：没有历史可补
    const empty = setup({ earliest: null })
    empty.scanFn.mockImplementation(async () => [])
    await empty.service.bootstrap([])
    await empty.service.fillHistory()
    expect([...empty.entries.keys()].sort()).toEqual(['2026-09-17', 'metadata'])
  })

  it('补不成（写不进盘）：告警一次，不反复重试；下次再要才再试', async () => {
    const h = setup()
    await h.service.bootstrap([])
    const write = h.storage.write.getMockImplementation()
    h.storage.write.mockImplementation(async () => { throw Object.assign(new Error('满了 /secret/path'), { code: 'ENOSPC' }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      h.scanned.length = 0
      // 页面收到通知就会再问一次：补不成时不能你来我往停不下来
      h.service.subscribe(() => { void h.service.getRangeRecords('2026-08-01', '2026-09-01', { wait: false }) })
      await h.service.getRangeRecords('2026-08-01', '2026-09-01', { wait: false })
      await settle(100)
      expect(h.scanned).toHaveLength(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0].join(' ')).toContain('ENOSPC')
      expect(warn.mock.calls[0].join(' ')).not.toContain('/secret/path')
    } finally {
      warn.mockRestore()
    }
    h.storage.write.mockImplementation(write)
    await h.service.getRangeRecords('2026-08-01', '2026-09-01', { wait: false })
    await settle(200)
    expect((await h.service.getRangeRecords('2026-08-01', '2026-09-01', { wait: false })).pending).toBe(false)
  })

  it('刚过零点、昨天还没封账：不会为它反复重扫', async () => {
    const h = setup({ now: '2026-09-17T15:58:00Z' })
    await h.service.bootstrap([])
    h.setNow('2026-09-17T16:02:00Z')
    h.scanned.length = 0
    h.service.subscribe(() => { void h.service.getRangeRecords('2026-09-10', '2026-09-18', { wait: false }) })
    const range = await h.service.getRangeRecords('2026-09-10', '2026-09-18', { wait: false })
    expect(range.pending).toBe(true)
    await settle(150)
    expect(h.scanned.length).toBeLessThanOrEqual(1)
    await h.service.tick()
    expect((await h.service.getRangeRecords('2026-09-10', '2026-09-18', { wait: false })).pending).toBe(false)
  })
})

describe('一天合成几行', () => {
  it('同一天同来源同供应商同模型合成一行，四类 Token 分别相加，截止时间以后的不算', async () => {
    const day = '2026-09-17'
    const h = setup({ earliest: day })
    h.scanFn.mockImplementation(async (id, start) => {
      if (dayKey(start) !== day) return []
      if (id === 'claude') return [rec(day, 1, { model: 'claude-opus-5', provider: undefined })]
      if (id !== 'codex') return []
      return [rec(day, 10), rec(day, 5), rec(day, 7, { provider: 'azure' }), rec(day, 2, { model: 'gpt-6-mini' }), rec(day, 4)]
    })
    await h.service.tick()
    const { records } = await h.service.getRangeRecords(day, '2026-09-18')
    expect(records.map(({ source, provider, model, input, output, cacheRead, cacheCreate }) => [source, provider, model, input, output, cacheRead, cacheCreate])).toEqual([
      ['claude', undefined, 'claude-opus-5', 1, 1, 2, 3],
      ['codex', 'openai', 'gpt-6-astra', 19, 3, 6, 9],
      ['codex', 'azure', 'gpt-6-astra', 7, 1, 2, 3],
      ['codex', 'openai', 'gpt-6-mini', 2, 1, 2, 3],
    ])
    expect(records.every((row) => dayKey(row.timestamp) === day)).toBe(true)
    expect('provider' in records[0]).toBe(false)
  })
})

describe('几个来源同时扫', () => {
  it('有扫描子进程时同一天的来源一起要；有一个被退出打断，这天不落盘', async () => {
    const waiting = []
    const executor = vi.fn((request) => new Promise((resolve, reject) => waiting.push({ source: request.source, resolve, reject })))
    executor.releaseWindow = vi.fn()
    const adapter = { status: async () => 'present', scan: vi.fn(), earliest: async () => null }
    const h = setup({ scanFn: undefined, sourceStatusFn: async (id) => (id === 'dsh' ? 'missing' : 'present'), scanExecutor: executor, background: null, extraSources: undefined })
    void adapter
    const filling = h.service.ensureRange('2026-09-17', '2026-09-18')
    await settle(5)
    expect(waiting.map((item) => item.source)).toEqual(expect.arrayContaining(['claude', 'codex']))
    waiting.find((item) => item.source === 'codex').resolve([rec('2026-09-17', 9)])
    waiting.find((item) => item.source === 'claude').reject(Object.assign(new Error('x'), { disposed: true }))
    for (const item of waiting) item.resolve([])
    await filling
    expect(h.entries.has('2026-09-17')).toBe(false)
    expect(executor.releaseWindow).toHaveBeenCalledTimes(1)
  })

  it('退出时只剩 DSH 还在扫：这天不落盘，也不把之前读好的盖成「读不出」', async () => {
    const day = '2026-09-17'
    const child = { on: () => {}, postMessage: vi.fn(), kill: vi.fn() } // 一直不回话
    const dsh = createDshWorkerRunner({ forkFn: () => child, logger: { warn: vi.fn() } })
    let closing = false
    const h = setup({ earliest: day })
    h.scanFn.mockImplementation(async (id, start, end) => {
      if (id !== 'dsh' || dayKey(start) !== day) return []
      return closing ? dsh(start, end, { strictScan: true }) : [rec(day, 8, { model: 'deepseek-flash' })]
    })
    await h.service.tick()
    const before = structuredClone(h.entries.get(day))
    expect(before.sources.dsh).toMatchObject({ status: 'ready', records: [{ input: 8 }] })
    closing = true
    h.setNow('2026-09-17T04:10:00Z')
    const refreshing = h.service.tick()
    await settle(40)
    expect(child.postMessage).toHaveBeenCalledTimes(1)
    await dsh.dispose()
    await refreshing
    expect(h.entries.get(day)).toEqual(before)
  })

  it('找最早日交给扫描子进程；哪家没找成的话，下次再找', async () => {
    const executor = vi.fn(async () => [])
    executor.releaseWindow = vi.fn()
    const dates = { claude: '2026-08-03', codex: null, dsh: '2026-08-09', agy: '2026-08-01' }
    let broken = true
    executor.earliest = vi.fn(async ({ source }) => {
      if (source === 'codex' && broken) throw Object.assign(new Error('子进程没了'), { interrupted: true })
      if (source === 'zcode' && broken) throw new Error('读不了')
      return dates[source] ?? null
    })
    const h = setup({ earliest: null, scanFn: undefined, sourceStatusFn: undefined, earliestFn: undefined, scanExecutor: executor, homeDir: '/nonexistent-home', env: {} })
    expect(await h.service.getEarliestDate()).toBe('2026-08-01')
    expect(executor.earliest.mock.calls.map(([request]) => request.source)).toEqual(expect.arrayContaining(['claude', 'codex', 'dsh', 'codepal', 'agy', 'zcode']))
    const calls = executor.earliest.mock.calls.length
    broken = false
    await h.service.getEarliestDate()
    expect(executor.earliest.mock.calls.length).toBeGreaterThan(calls)
    const settled = executor.earliest.mock.calls.length
    await h.service.getEarliestDate()
    expect(executor.earliest.mock.calls.length).toBe(settled)
    expect(await h.service.getSourceEarliestDate('claude')).toBe('2026-08-03')
  })
})
