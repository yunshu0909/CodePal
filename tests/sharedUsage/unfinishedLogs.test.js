/* @vitest-environment node */
/**
 * 记录还在写（正在同步、恢复、补写）的时候算到它：不能当成写完了封账。
 * @module tests/sharedUsage/unfinishedLogs
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const { createSharedUsageStatistics, createStatisticsStorage } = require('../../electron/services/sharedUsageStatistics')
const { createUsageScanRequestHandler } = require('../../electron/services/usageScanWorker')
const { createUsageScanWorkerRunner } = require('../../electron/services/usageScanWorkerClient')
const { createDshRequestHandler } = require('../../electron/services/dshUsageWorker')
const { createDshWorkerRunner } = require('../../electron/services/dshUsageWorkerClient')

const DAY = '2026-11-12'
const at = (day, hour) => `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
const zstd = (rows) => Buffer.concat(rows.map((row) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n'))))
const claudeRow = (id, input, time) => ({ type: 'assistant', cwd: '/Users/demo/app', message: { id, model: 'claude-opus-5', usage: { input_tokens: input, output_tokens: 0 } }, timestamp: time })
const codexCount = (total, time) => ({ timestamp: time, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, total_tokens: total } } } })
const dshRow = (turn, input, time) => ({ type: 'assistant/message', seq: turn, time: Date.parse(time), data: { turn, step: 1, usage: { inputTokens: input, outputTokens: 0 }, message: { source: { model: 'deepseek-flash' } } } })
const agyRow = (step, input, time) => ({ created_at: time, model: 'gemini-helium-high', input_tokens: input, output_tokens: 0, step_index: step })
const kimiRow = (id, input, time) => ({ type: 'context.append_loop_event', time: Date.parse(time), event: { type: 'step.end', uuid: id, usage: { inputOther: input, output: 0 } } })

/** 每家一份会话：11 月 12 日两条，10 和 90 */
const SOURCES = {
  claude: { file: '.claude/projects/-Users-demo-app/a.jsonl', body: () => Buffer.from(jsonl([claudeRow('m1', 10, at(DAY, 3)), claudeRow('m2', 90, at(DAY, 4))])), nextDay: () => Buffer.from(jsonl([claudeRow('m3', 2, at('2026-11-13', 4))])) },
  codex: { file: `.codex/sessions/2026/11/12/rollout-a-00000001-1111-2222-3333-444444444444.jsonl`, body: () => Buffer.from(jsonl([{ timestamp: at(DAY, 3), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/Users/demo/app' } }, codexCount(10, at(DAY, 3)), codexCount(100, at(DAY, 4))])), nextDay: () => Buffer.from(jsonl([codexCount(102, at('2026-11-13', 4))])) },
  dsh: { file: '.dsh/sessions/--demo--/session-x/session.v3.jsonl.zstd', body: () => zstd([{ type: 'session', id: 'x', createdAt: Date.parse(at(DAY, 3)), cwd: '/Users/demo/app' }, dshRow(1, 10, at(DAY, 3)), dshRow(2, 90, at(DAY, 4))]), nextDay: () => zstd([dshRow(3, 2, at('2026-11-13', 4))]) },
  agy: { file: '.gemini/antigravity-cli/brain/one/.system_generated/logs/transcript_full.jsonl', body: () => Buffer.from(jsonl([agyRow(1, 10, at(DAY, 3)), agyRow(2, 90, at(DAY, 4))])), nextDay: () => Buffer.from(jsonl([agyRow(3, 2, at('2026-11-13', 4))])) },
  kimi: { file: '.kimi-code/sessions/p/s/agents/main/wire.jsonl', body: () => Buffer.from(jsonl([kimiRow('u1', 10, at(DAY, 3)), kimiRow('u2', 90, at(DAY, 4))])), nextDay: () => Buffer.from(jsonl([kimiRow('u3', 2, at('2026-11-13', 4))])) },
}

function put(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
function setup(home = tempDir('unfinished-')) {
  let now = new Date('2026-12-22T04:00:00Z')
  const make = (extra = {}) => createSharedUsageStatistics({ homeDir: home, env: {}, nowFn: () => now, ...extra })
  const stored = (key) => { try { return JSON.parse(fs.readFileSync(path.join(home, '.ai-workbench/source-daily-stats', key + '.json'), 'utf8')) } catch { return null } }
  return { home, make, stored, later: (minutes) => { now = new Date(now.getTime() + minutes * 60000) } }
}
const inputs = (partition) => partition.records.map((record) => record.input)
const totalOf = async (service) => (await service.getCalendar({ month: '2026-11' })).days[DAY]?.total

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe.each(Object.keys(SOURCES))('%s：补往期时正赶上这份记录还没写完', (source) => {
  const { file, body, nextDay } = SOURCES[source]

  it('最后一条只写了一半：先给能看的数、不封账；写完以后重开，补回来再封账', async () => {
    const h = setup()
    const target = path.join(h.home, file)
    put(target, body().subarray(0, body().length - 4))
    const first = h.make()
    await first.bootstrap([])
    await first.fillHistory()
    expect(inputs(h.stored(DAY).sources[source])).toEqual([10])
    expect(h.stored(DAY).sources[source].complete).toBe(false)
    // 还没写进来的可能是这天的，也可能是再往后的：都等着
    expect(h.stored('metadata').waitingDays).toEqual(expect.arrayContaining([DAY, '2026-11-13']))
    // 3.0.2 见到 openDays 会整天重扫，把别家封好的清掉：只放真要整天重算的
    expect(h.stored('metadata').openDays).toEqual(['2026-12-22'])
    // 看得到、不转圈；页面来回问也不重扫
    const before = first.snapshot().scans
    expect(await first.getCalendar({ month: '2026-11' })).toMatchObject({ loading: false, days: { [DAY]: { status: 'ready', total: 10 } } })
    expect(await first.getRangeRecords(DAY, '2026-11-13')).toMatchObject({ pending: false, failedSources: [] })
    expect(first.snapshot().scans).toBe(before)

    put(target, body())
    h.later(6)
    const again = h.make()
    await again.bootstrap([])
    await again.fillHistory()
    expect(await totalOf(again)).toBe(100)
    expect(h.stored(DAY).sources[source]).toMatchObject({ status: 'ready', complete: true })
    expect(h.stored('metadata')).toMatchObject({ openDays: ['2026-12-22'] })
    expect(h.stored('metadata').waitingDays).toBeUndefined()
  })

  it.each([['只补这一天的', false], ['一次补进来的跨到了第二天', true]])('读完以后又接着写：一样不封账，五分钟后的刷新补上（%s）', async (_, crossing) => {
    const h = setup()
    const target = path.join(h.home, file)
    const whole = crossing ? Buffer.concat([body(), nextDay()]) : body()
    const oneRow = source === 'dsh' ? zstd([{ type: 'session', id: 'x', createdAt: Date.parse(at(DAY, 3)), cwd: '/Users/demo/app' }, dshRow(1, 10, at(DAY, 3))]).length : whole.lastIndexOf('\n', body().length - 2) + 1
    const service = h.make({ earliestFn: async () => DAY })
    await service.bootstrap([])
    // 算到这天时正在同步：读完那一刻，又写进来后一半
    put(target, whole.subarray(0, oneRow))
    let grown = false
    const grow = () => { if (!grown) { grown = true; fs.appendFileSync(target, whole.subarray(oneRow)) } }
    const names = new Map()
    const { openSync, closeSync, readFileSync } = fs
    vi.spyOn(fs, 'openSync').mockImplementation((name, ...rest) => { const handle = openSync(name, ...rest); names.set(handle, String(name)); return handle })
    vi.spyOn(fs, 'closeSync').mockImplementation((handle) => { closeSync(handle); if (names.get(handle) === target && source !== 'dsh') grow() })
    vi.spyOn(fs, 'readFileSync').mockImplementation((name, ...rest) => { const read = readFileSync(name, ...rest); if (name === target) grow(); return read })
    const promises = require('node:fs/promises')
    const readFile = promises.readFile
    vi.spyOn(promises, 'readFile').mockImplementation(async (name, ...rest) => { const read = await readFile(name, ...rest); if (name === target) grow(); return read })
    await service.ensureRange(DAY, '2026-11-13')
    expect(grown).toBe(true)
    expect(inputs(h.stored(DAY).sources[source])).toEqual([10])
    expect(h.stored(DAY).sources[source].complete).toBe(false)
    vi.restoreAllMocks()
    h.later(6)
    await service.tick()
    expect(await totalOf(service)).toBe(100)
    expect(h.stored(DAY).sources[source].complete).toBe(true)
  })
})

describe('什么不算还在写', () => {
  const file = SOURCES.claude.file

  it('最后一条写全了、只差换行：照算，封账', async () => {
    const h = setup()
    const whole = SOURCES.claude.body()
    put(path.join(h.home, file), whole.subarray(0, whole.length - 1))
    const service = h.make()
    await service.bootstrap([])
    await service.fillHistory()
    expect(h.stored(DAY).sources.claude).toMatchObject({ complete: true, records: [{ input: 10 }, { input: 90 }] })
    expect(h.stored('metadata').openDays).toEqual(['2026-12-22'])
  })

  it('写到一半就没了、十分钟没人再动：不会再来，封账，以后不再反复读', async () => {
    const h = setup()
    const whole = SOURCES.claude.body()
    put(path.join(h.home, file), whole.subarray(0, whole.length - 4))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60000 })
    const service = h.make()
    await service.bootstrap([])
    await service.fillHistory()
    expect(h.stored(DAY).sources.claude).toMatchObject({ complete: true, records: [{ input: 10 }] })
    const before = service.snapshot().scans
    h.later(6)
    await service.tick()
    // 只有今天那一轮
    expect(service.snapshot().scans - before).toBe(1)
  })

  it('正在用的会话（最后一条是今天的、只写了一半）：以前的日子照样封账', async () => {
    const h = setup()
    const rows = jsonl([claudeRow('m1', 10, at(DAY, 3)), claudeRow('m2', 90, at('2026-11-20', 4)), { type: 'user', timestamp: '2026-12-22T03:59:00.000Z', message: { content: '还在聊' } }])
    put(path.join(h.home, file), rows + JSON.stringify(claudeRow('m3', 5, '2026-12-22T03:59:30.000Z')).slice(0, -20))
    // 刚开的会话，一条用量都还没有
    put(path.join(h.home, '.claude/projects/-Users-demo-app/new.jsonl'), '{"type":"user","timestamp":"2026-12-22T03:59:50.000Z","message":{"content":"第一')
    const service = h.make()
    await service.bootstrap([])
    await service.fillHistory()
    for (const key of [DAY, '2026-11-13', '2026-11-20', '2026-12-21']) expect(h.stored(key).sources.claude.complete).toBe(true)
    expect(h.stored('metadata').openDays).toEqual(['2026-12-22'])
  })
})

describe('没写完的那天以后怎么补', () => {
  it('刷新时只重读没写完的那一家，别家封好的不动；连着几天没写完只列一次目录', async () => {
    const h = setup()
    const whole = SOURCES.claude.body()
    put(path.join(h.home, SOURCES.claude.file), whole.subarray(0, whole.length - 4))
    put(path.join(h.home, SOURCES.codex.file), SOURCES.codex.body())
    const service = h.make()
    await service.bootstrap([])
    await service.fillHistory()
    // 后面的日子里也可能还有没写进来的，一起等
    expect(h.stored('2026-11-13').sources.claude.complete).toBe(false)
    expect(h.stored(DAY).sources.codex.complete).toBe(true)
    // codex 的记录清理掉了：不许因为等 claude 把它清零
    fs.rmSync(path.join(h.home, SOURCES.codex.file))
    put(path.join(h.home, SOURCES.claude.file), whole)
    h.later(6)
    const listed = vi.spyOn(fs, 'readdirSync')
    await service.tick()
    // 补那几天一次，今天一次
    expect(listed.mock.calls.filter(([dir]) => dir === path.join(h.home, '.claude/projects')).length).toBeLessThanOrEqual(2)
    expect(await totalOf(service)).toBe(200)
    expect(h.stored('metadata').openDays).toEqual(['2026-12-22'])
  })

  it('先记下「这天还要再算」再存这天：存到一半断电也不会漏掉', async () => {
    const h = setup()
    const whole = SOURCES.claude.body()
    put(path.join(h.home, SOURCES.claude.file), whole.subarray(0, whole.length - 4))
    const real = createStatisticsStorage(h.home)
    const service = h.make({ storage: { ...real, write: async (key, value) => {
      if (key === DAY) throw Object.assign(new Error('断电'), { code: 'EIO' })
      return real.write(key, value)
    } } })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await service.bootstrap([])
    await service.fillHistory()
    expect(h.stored(DAY)).toBeNull()
    expect(h.stored('metadata').waitingDays).toContain(DAY)
  })
})

it('在旧版里打开过、「等着」的名单被它丢了：日文件上写着没写完，照样接着等', async () => {
  const h = setup()
  const whole = SOURCES.claude.body()
  put(path.join(h.home, SOURCES.claude.file), whole.subarray(0, whole.length - 4))
  await h.make().ensureRange(DAY, '2026-11-13')
  const file = path.join(h.home, '.ai-workbench/source-daily-stats/metadata.json')
  const { waitingDays, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'))
  expect(waitingDays).toEqual([DAY])
  fs.writeFileSync(file, JSON.stringify(rest))
  put(path.join(h.home, SOURCES.claude.file), whole)
  h.later(6)
  const again = h.make({ earliestFn: async () => DAY })
  await again.getCalendar({ month: '2026-11' })
  await again.tick()
  expect(await totalOf(again)).toBe(100)
})

describe('在扫描子进程里算', () => {
  const child = (handle) => {
    const handlers = {}
    return {
      on: (event, fn) => { (handlers[event] ||= []).push(fn) },
      kill: () => {},
      postMessage: (message) => { void Promise.resolve(handle(structuredClone(message))).then((reply) => { if (reply?.id !== undefined) handlers.message.forEach((fn) => fn(structuredClone(reply))) }) },
    }
  }

  it('没写完的话子进程带回来，交给统计；写完的不带', async () => {
    const h = setup()
    const cut = (source) => { const { file, body } = SOURCES[source]; put(path.join(h.home, file), body().subarray(0, body().length - 4)) }
    const ask = { start: new Date('2026-11-11T16:00:00Z'), end: new Date('2026-11-12T16:00:00Z'), homeDir: h.home, env: {}, windowKey: 'w', windowStart: new Date('2026-11-11T16:00:00Z') }
    const run = createUsageScanWorkerRunner({ forkFn: () => child(createUsageScanRequestHandler()) })
    const dsh = createDshWorkerRunner({ homeDir: h.home, env: {}, forkFn: () => child(createDshRequestHandler()) })
    const scan = async (source, windowKey) => {
      const onUnfinished = vi.fn()
      const records = source === 'dsh'
        ? await dsh(ask.start, ask.end, { strictScan: true, windowKey, windowStart: ask.windowStart, onUnfinished })
        : await run({ ...ask, source, windowKey, onUnfinished })
      return [records.map((record) => record.input), onUnfinished.mock.calls.length > 0]
    }
    for (const source of Object.keys(SOURCES)) {
      cut(source)
      expect([source, ...(await scan(source, 'w1'))]).toEqual([source, [10], true])
      put(path.join(h.home, SOURCES[source].file), SOURCES[source].body())
      expect([source, ...(await scan(source, 'w2'))]).toEqual([source, [10, 90], false])
    }
  })

  it('整条路走一遍：子进程说没写完，这天就不封账', async () => {
    const h = setup()
    const { file, body } = SOURCES.claude
    put(path.join(h.home, file), body().subarray(0, body().length - 4))
    const service = h.make({ scanExecutor: createUsageScanWorkerRunner({ forkFn: () => child(createUsageScanRequestHandler()) }) })
    await service.ensureRange(DAY, '2026-11-13')
    expect(h.stored(DAY).sources.claude).toMatchObject({ complete: false, unfinished: true, records: [{ input: 10 }] })
    expect(h.stored(DAY).sources.codex.complete).toBe(true)
  })

  it('同一趟里先看过一次是写完的，后来又写进来了：再算别的日子时看得出来', async () => {
    const h = setup()
    const { file, body } = SOURCES.claude
    const whole = body()
    const oneRow = whole.indexOf('\n') + 1
    put(path.join(h.home, file), whole.subarray(0, oneRow))
    const handle = createUsageScanRequestHandler()
    const ask = (day, next) => handle({ id: 1, source: 'claude', start: `${day}T16:00:00.000Z`, end: `${next}T16:00:00.000Z`, homeDir: h.home, env: {}, windowKey: 'w', windowStart: '2026-11-01T16:00:00.000Z' })
    expect((await ask('2026-11-12', '2026-11-13')).unfinished).toBeUndefined()
    fs.appendFileSync(path.join(h.home, file), whole.subarray(oneRow))
    expect(await ask('2026-11-11', '2026-11-12')).toMatchObject({ unfinished: true, records: [{ input: 10 }] })
  })
})
