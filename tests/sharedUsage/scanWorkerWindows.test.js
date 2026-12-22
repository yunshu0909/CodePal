/* @vitest-environment node */
/**
 * 扫描子进程：换一次查询也不重读没变过的文件；大来源各用一个子进程；最早日也在子进程里找。
 * @module tests/sharedUsage/scanWorkerWindows
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const { createUsageScanRequestHandler } = require('../../electron/services/usageScanWorker')
const { createUsageScanWorkerRunner } = require('../../electron/services/usageScanWorkerClient')
const { createUsageScanWorkerPool } = require('../../electron/services/usageScanWorkerPool')
const { createDshRequestHandler } = require('../../electron/services/dshUsageWorker')
const { createDshWorkerRunner } = require('../../electron/services/dshUsageWorkerClient')
const { scanDshLogs, setDshIsolatedRunner, releaseDshWindow } = require('../../electron/services/usageLogScan/dsh')

const DAY = 86400000
const FIRST = Date.parse('2026-11-01T16:00:00Z')
const day = (n) => ({ start: new Date(FIRST + n * DAY).toISOString(), end: new Date(FIRST + (n + 1) * DAY).toISOString() })
const at = (n) => new Date(FIRST + n * DAY + 3 * 3600000)
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
function put(file, body, mtime) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
  fs.utimesSync(file, mtime, mtime)
}
const claudeRow = (id, input, time) => ({ type: 'assistant', timestamp: time.toISOString(), cwd: '/Users/demo/app', message: { id, model: 'claude-opus-5', usage: { input_tokens: input, output_tokens: 1 } } })

function claudeHome() {
  const root = tempDir('worker-windows-')
  put(path.join(root, '.claude/projects/-demo/a.jsonl'), jsonl([claudeRow('a0', 1, at(0)), claudeRow('a5', 2, at(5))]), at(5))
  put(path.join(root, '.claude/projects/-demo/b.jsonl'), jsonl([claudeRow('b3', 3, at(3))]), at(3))
  return root
}
/** 这些文件早就写完了（刚写的会多看一眼末尾，见 unfinishedLogs.test.js） */
const longAfterWriting = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600000 })
function countOpens() {
  const opened = new Map()
  const real = fs.openSync
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...rest) => {
    if (String(file).includes('.jsonl')) opened.set(path.basename(String(file)), (opened.get(path.basename(String(file))) || 0) + 1)
    return real.call(fs, file, ...rest)
  })
  return opened
}
function fakeChild(reply) {
  const handlers = {}
  const child = {
    on: (event, fn) => { (handlers[event] ||= []).push(fn) },
    emit: (event, value) => (handlers[event] || []).forEach((fn) => fn(value)),
    kill: vi.fn(),
  }
  child.postMessage = vi.fn((message) => { if (message.id !== undefined && reply) child.emit('message', { id: message.id, ...reply(message) }) })
  return child
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  setDshIsolatedRunner(null)
})

describe('Claude / Codex / agy 等的扫描子进程', () => {
  it('换了好几次查询，没变过的文件只打开一次；丢掉旧明细以后再要，数一样', async () => {
    const homeDir = claudeHome()
    const handle = createUsageScanRequestHandler()
    const ask = (n, windowKey, id = n) => handle({ id, source: 'claude', ...day(n), homeDir, env: {}, windowKey, windowStart: day(0).start })
    longAfterWriting()
    const opened = countOpens()
    const first = await ask(5, 'w1')
    expect(first.records.map((record) => record.input)).toEqual([2])
    for (const [n, key] of [[3, 'w1'], [0, 'w2'], [5, 'w2'], [3, 'w3']]) expect((await ask(n, key)).ok).toBe(true)
    expect([...opened]).toEqual([['a.jsonl', 1], ['b.jsonl', 1]])
    // 查询都结束了：两天前的明细不再占内存，要的时候重读
    for (const windowKey of ['w1', 'w2', 'w3']) await handle({ type: 'releaseWindow', windowKey })
    expect((await ask(0, 'w4')).records.map((record) => record.input)).toEqual([1])
    expect(opened.get('a.jsonl')).toBe(2)
  })

  it('还有别的查询没结束时，释放一个不丢明细', async () => {
    const homeDir = claudeHome()
    const handle = createUsageScanRequestHandler()
    const ask = (n, windowKey) => handle({ id: n, source: 'claude', ...day(n), homeDir, env: {}, windowKey, windowStart: day(0).start })
    longAfterWriting()
    const opened = countOpens()
    await ask(5, 'history')
    await ask(5, 'tick')
    await handle({ type: 'releaseWindow', windowKey: 'tick' })
    await ask(0, 'history')
    expect(opened.get('a.jsonl')).toBe(1)
  })

  it('最早日：给出这个来源最早有记录的那天，没有记录给 null，补充来源读不了照报错', async () => {
    const homeDir = claudeHome()
    const handle = createUsageScanRequestHandler()
    const ask = (source, extra = {}) => handle({ id: 1, type: 'earliest', source, homeDir, env: {}, ...extra })
    expect(await ask('claude')).toEqual({ id: 1, ok: true, earliest: '2026-11-02' })
    expect(await ask('codex')).toEqual({ id: 1, ok: true, earliest: null })
    expect(await ask('dsh')).toEqual({ id: 1, ok: true, earliest: null })
    expect(await ask('agy')).toEqual({ id: 1, ok: true, earliest: null })
    // 主来源的目录读不了当没有（和以前一样），补充来源的读不了要让调用方知道、下次再找
    const brain = path.join(homeDir, '.gemini/antigravity-cli/brain')
    fs.mkdirSync(brain, { recursive: true })
    fs.chmodSync(brain, 0o000)
    try {
      expect(await ask('agy')).toMatchObject({ id: 1, ok: false, error: { code: 'EACCES' } })
    } finally {
      fs.chmodSync(brain, 0o700)
    }
    expect(await ask('没有这个来源')).toMatchObject({ id: 1, ok: false })
  })

  it('客户端：最早日原样交回；回得不像日期、子进程没了都报失败', async () => {
    const replies = [{ ok: true, earliest: '2026-11-02' }, { ok: true, earliest: null }, { ok: true, earliest: 7 }, { ok: false, error: { code: 'EACCES', message: 'x' } }]
    const child = fakeChild(() => replies.shift())
    const run = createUsageScanWorkerRunner({ forkFn: () => child, logger: { warn: vi.fn() } })
    const ask = () => run.earliest({ source: 'claude', homeDir: '/home/u', env: { CLAUDE_CONFIG_DIR: '/x', OPENAI_API_KEY: 'sk-不该出现' } })
    expect(await ask()).toBe('2026-11-02')
    expect(await ask()).toBeNull()
    await expect(ask()).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_FAILED' })
    await expect(ask()).rejects.toMatchObject({ code: 'EACCES' })
    expect(child.postMessage.mock.calls[0][0]).toMatchObject({ type: 'earliest', source: 'claude', homeDir: '/home/u', env: { CLAUDE_CONFIG_DIR: '/x' } })
    expect(JSON.stringify(child.postMessage.mock.calls)).not.toContain('不该出现')
    await run.dispose()
    await expect(ask()).rejects.toMatchObject({ disposed: true })
  })
})

describe('几个扫描子进程分工', () => {
  it('Claude 一家子、Codex 各用一个，其余共用；没用到的不启动；释放和退出都通知到', async () => {
    const children = []
    const pool = createUsageScanWorkerPool({
      forkFn: () => { const child = fakeChild((message) => (message.type === 'earliest' ? { ok: true, earliest: null } : { ok: true, records: [] })); children.push(child); return child },
      logger: { warn: vi.fn() },
    })
    const ask = (source) => pool({ source, ...day(1), homeDir: '/home/u', windowKey: 'w' })
    await ask('claude')
    expect(children).toHaveLength(1)
    for (const source of ['codepal', 'crewdeck-claude', 'codex', 'agy', 'zcode', 'kimi', 'minimax', 'crewdeck-dsh']) await ask(source)
    const sources = children.map((child) => child.postMessage.mock.calls.map(([message]) => message.source))
    expect(sources).toEqual([['claude', 'codepal', 'crewdeck-claude'], ['codex'], ['agy', 'zcode', 'kimi', 'minimax', 'crewdeck-dsh']])
    pool.releaseWindow('w')
    for (const child of children) expect(child.postMessage.mock.calls.at(-1)[0]).toEqual({ type: 'releaseWindow', windowKey: 'w' })
    await pool.dispose()
    for (const child of children) expect(child.kill).toHaveBeenCalledTimes(1)
    await expect(ask('claude')).rejects.toMatchObject({ disposed: true })
    expect(children).toHaveLength(3)
  })

  it('找最早日单独用一个临时的，不挡扫描；同时找几家共用，都找完就收；下次再找再开', async () => {
    const children = []
    const pool = createUsageScanWorkerPool({
      forkFn: () => { const child = fakeChild(); children.push(child); return child },
      logger: { warn: vi.fn() },
    })
    const answer = (child, index, earliest) => child.emit('message', { id: child.postMessage.mock.calls[index][0].id, ok: true, earliest })
    const claude = pool.earliest({ source: 'claude', homeDir: '/home/u' })
    const agy = pool.earliest({ source: 'agy', homeDir: '/home/u' })
    expect(children).toHaveLength(1)
    expect(children[0].postMessage.mock.calls.map(([message]) => [message.type, message.source])).toEqual([['earliest', 'claude'], ['earliest', 'agy']])
    // 正在找的时候要扫描：不和它挤
    void pool({ source: 'agy', ...day(1), homeDir: '/home/u', windowKey: 'w' }).catch(() => {})
    expect(children).toHaveLength(2)
    answer(children[0], 0, '2026-08-06')
    expect(await claude).toBe('2026-08-06')
    expect(children[0].kill).not.toHaveBeenCalled()
    answer(children[0], 1, null)
    expect(await agy).toBeNull()
    expect(children[0].kill).toHaveBeenCalledTimes(1)
    const again = pool.earliest({ source: 'codex', homeDir: '/home/u' })
    expect(children).toHaveLength(3)
    // 正在找的时候退出应用：一起结束，不当成「没有记录」
    await pool.dispose()
    await expect(again).rejects.toMatchObject({ disposed: true })
    expect(children[2].kill).toHaveBeenCalledTimes(1)
    await expect(pool.earliest({ source: 'codex', homeDir: '/home/u' })).rejects.toMatchObject({ disposed: true })
    expect(children).toHaveLength(3)
  })
})

describe('DSH 的扫描子进程', () => {
  const dshRow = (turn, input, time) => ({ type: 'assistant/message', seq: turn, time: time.getTime(), data: { turn, step: 1, usage: { inputTokens: input, outputTokens: 1 }, message: { source: { model: 'deepseek-flash' } } } })
  function dshHome() {
    const root = tempDir('worker-dsh-')
    const rows = [{ type: 'session', id: 'x', createdAt: at(0).getTime(), cwd: '/Users/demo/app' }, dshRow(1, 4, at(0)), dshRow(2, 6, at(4))]
    put(path.join(root, '.dsh/sessions/--demo--/session-x/session.v3.jsonl.zstd'), Buffer.concat(rows.map((row) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))), at(4))
    return root
  }

  it('换了查询也不重读没变过的会话', async () => {
    const homeDir = dshHome()
    const handle = createDshRequestHandler()
    const opened = new Map()
    const promises = require('node:fs/promises')
    const real = promises.readFile
    vi.spyOn(promises, 'readFile').mockImplementation((file, ...rest) => { opened.set(String(file), (opened.get(String(file)) || 0) + 1); return real.call(promises, file, ...rest) })
    const ask = (n, windowKey) => handle({ id: n, ...day(n), homeDir, env: {}, strictScan: true, windowKey, windowStart: day(0).start })
    expect((await ask(4, 'w1')).records.map((record) => record.input)).toEqual([6])
    expect((await ask(0, 'w2')).records.map((record) => record.input)).toEqual([4])
    expect([...opened.values()].every((times) => times === 1)).toBe(true)
  })

  it('退出时正在扫的标明是退出打断，不算读不出；退出以后不再启动', async () => {
    const child = fakeChild()
    const forkFn = vi.fn(() => child)
    const warn = vi.fn()
    const run = createDshWorkerRunner({ homeDir: '/home/u', forkFn, logger: { warn } })
    const range = [new Date(day(1).start), new Date(day(1).end)]
    const strict = run(...range, { strictScan: true })
    const loose = run(...range)
    await run.dispose()
    await expect(strict).rejects.toMatchObject({ message: 'DSH_WORKER_UNAVAILABLE', disposed: true })
    expect(await loose).toEqual([])
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
    await expect(run(...range, { strictScan: true })).rejects.toMatchObject({ disposed: true })
    expect(await run(...range)).toEqual([])
    await run.dispose()
    expect(forkFn).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('不是退出、是子进程自己没了：照旧算读不出，不带退出标记', async () => {
    const child = fakeChild()
    const run = createDshWorkerRunner({ homeDir: '/home/u', forkFn: () => child, logger: { warn: vi.fn() } })
    const strict = run(new Date(day(1).start), new Date(day(1).end), { strictScan: true })
    child.emit('exit', 1)
    const error = await strict.catch((reason) => reason)
    expect(error.message).toBe('DSH_WORKER_UNAVAILABLE')
    expect(error.disposed).toBeUndefined()
  })

  it('有窗口才把窗口带给子进程，用完能释放；没启动过就不为释放启动', async () => {
    const child = fakeChild(() => ({ ok: true, records: [] }))
    const forkFn = vi.fn(() => child)
    const run = createDshWorkerRunner({ homeDir: '/home/u', forkFn })
    setDshIsolatedRunner(run)
    releaseDshWindow('没用过')
    expect(forkFn).not.toHaveBeenCalled()
    const range = [new Date(day(1).start), new Date(day(1).end)]
    await scanDshLogs(...range, { strictScan: true })
    expect(child.postMessage.mock.calls[0][0]).not.toHaveProperty('windowKey')
    await scanDshLogs(...range, { strictScan: true, windowKey: 'w', windowStart: new Date(day(0).start) })
    expect(child.postMessage.mock.calls[1][0]).toMatchObject({ windowKey: 'w', windowStart: day(0).start, strictScan: true })
    releaseDshWindow('w')
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'releaseWindow', windowKey: 'w' })
  })
})
