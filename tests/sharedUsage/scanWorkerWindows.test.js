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
  setDshIsolatedRunner(null)
})

describe('Claude / Codex / agy 等的扫描子进程', () => {
  it('换了好几次查询，没变过的文件只打开一次；丢掉旧明细以后再要，数一样', async () => {
    const homeDir = claudeHome()
    const handle = createUsageScanRequestHandler()
    const ask = (n, windowKey, id = n) => handle({ id, source: 'claude', ...day(n), homeDir, env: {}, windowKey, windowStart: day(0).start })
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
    // 找最早日都给共用的那个，不和大来源补数抢
    await pool.earliest({ source: 'claude', homeDir: '/home/u' })
    expect(children[2].postMessage.mock.calls.at(-1)[0]).toMatchObject({ type: 'earliest', source: 'claude' })
    pool.releaseWindow('w')
    for (const child of children) expect(child.postMessage.mock.calls.at(-1)[0]).toEqual({ type: 'releaseWindow', windowKey: 'w' })
    await pool.dispose()
    for (const child of children) expect(child.kill).toHaveBeenCalledTimes(1)
    await expect(ask('claude')).rejects.toMatchObject({ disposed: true })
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
