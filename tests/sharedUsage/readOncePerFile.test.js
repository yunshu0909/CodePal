/* @vitest-environment node */
/**
 * 逐日统计时每份会话文件只读一遍（第一次打开慢的主因）。
 * 对照组是「每天各自从头扫」：不给窗口上下文时就走那条老路，结果必须逐条一样。
 * @module tests/sharedUsage/readOncePerFile
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const promises = require('node:fs/promises')
const { createLogScanWindowContext } = require('../../electron/logScanner')
const { createFileRecordsRegistry } = require('../../electron/usageFileRecords')
const { scanClaudeLogs } = require('../../electron/services/usageLogScan/claude')
const { scanCodexLogs } = require('../../electron/services/usageLogScan/codex')
const { scanAgyLogs } = require('../../electron/services/usageLogScan/agy')
const { scanDshLogsInProcess } = require('../../electron/services/usageLogScan/dsh')

const DAY = 86400000
const FIRST = Date.parse('2026-11-01T16:00:00Z') // 北京 11-02 零点
const DAYS = Array.from({ length: 10 }, (_, i) => [new Date(FIRST + i * DAY), new Date(FIRST + (i + 1) * DAY)])
const at = (day, hour = 3) => new Date(FIRST + day * DAY + hour * 3600000)
const lines = (rows) => rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n'
function put(file, body, mtime) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
  fs.utimesSync(file, mtime, mtime)
}

const claudeRow = (id, input, time, extra = {}) => ({ type: 'assistant', timestamp: time.toISOString(), cwd: '/Users/demo/app', message: { id, model: 'claude-opus-5', usage: { input_tokens: input, output_tokens: 2 } }, ...extra })
const codexCount = (total, time) => ({ timestamp: time.toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: total, cached_input_tokens: Math.floor(total / 2), output_tokens: total / 10, total_tokens: total * 1.1 } } } })
const agyRow = (step, input, time) => ({ created_at: time.toISOString(), model: 'gemini-helium-high', input_tokens: input, output_tokens: 1, cache_read_tokens: 3, step_index: step })
const dshRow = (turn, step, input, time) => ({ type: 'assistant/message', seq: turn * 10 + step, time: time.getTime(), data: { turn, step, usage: { inputTokens: input, outputTokens: 5 }, message: { source: { model: 'deepseek-flash' } } } })
const uuid = (n) => `${String(n).padStart(8, '0')}-1111-2222-3333-444444444444`

/** 四家各几份会话：跨好几天的、只在一天的、同一条消息写两遍的、同一会话拆成两份的、没有用量的、修改时间比内容早的 */
function home() {
  const root = tempDir('read-once-')
  const claude = path.join(root, '.claude/projects/-Users-demo-app')
  put(path.join(claude, 'long.jsonl'), lines(Array.from({ length: 40 }, (_, i) => claudeRow(`m${i}`, i + 1, at(Math.floor(i / 5), i % 5)))), at(9))
  put(path.join(claude, 'dup.jsonl'), lines([claudeRow('same', 5, at(2, 1)), claudeRow('same', 50, at(2, 2)), claudeRow('same', 70, at(3, 1)), claudeRow(undefined, 8, at(3, 2))]), at(3))
  put(path.join(claude, 'dup-copy.jsonl'), lines([claudeRow('same', 50, at(2, 2)), claudeRow(undefined, 9, at(3, 2))]), at(4))
  put(path.join(claude, 'none.jsonl'), lines([{ type: 'user', message: { content: '没有用量' } }]), at(9))
  put(path.join(claude, 'touched-early.jsonl'), lines([claudeRow('early', 1, at(1)), claudeRow('late', 2, at(6))]), at(2))
  const codex = path.join(root, '.codex/sessions/2026/11/02')
  const head = [{ timestamp: at(0).toISOString(), type: 'session_meta', payload: { model_provider: 'openai' } }, { timestamp: at(0).toISOString(), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/Users/demo/app' } }]
  put(path.join(codex, `rollout-a-${uuid(1)}.jsonl`), lines([...head, ...Array.from({ length: 30 }, (_, i) => codexCount((i + 1) * 100, at(Math.floor(i / 4), i % 4)))]), at(8))
  put(path.join(codex, `rollout-b-${uuid(2)}.jsonl`), lines([...head, codexCount(500, at(1)), codexCount(900, at(2))]), at(2))
  put(path.join(codex, `rollout-c-${uuid(2)}.jsonl`), lines([...head, codexCount(700, at(2)), codexCount(1500, at(4))]), at(4))
  put(path.join(codex, `rollout-d-${uuid(3)}.jsonl`), lines([{ timestamp: at(0).toISOString(), type: 'session_meta', payload: { forked_from_id: 'x' } }, ...head, codexCount(400, at(5)), codexCount(800, at(5, 4))]), at(5))
  put(path.join(codex, `rollout-e-${uuid(4)}.jsonl`), lines(head), at(9))
  const agy = (id, rows, mtime) => put(path.join(root, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript_full.jsonl'), lines(rows), mtime)
  agy('one', [...Array.from({ length: 20 }, (_, i) => agyRow(i, i + 1, at(Math.floor(i / 3)))), agyRow(4, 99, at(1, 9)), { created_at: at(0).toISOString(), content: '没有用量 "input_tokens"' }, '坏行{'], at(7))
  agy('two', [agyRow(1, 10, at(8))], at(8))
  const dsh = (id, name, rows, mtime) => put(path.join(root, '.dsh/sessions/--demo--', `session-${id}`, name), Buffer.concat(rows.map((row) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))), mtime)
  const header = (id, created) => ({ type: 'session', id, createdAt: created.getTime(), cwd: '/Users/demo/app' })
  dsh('x', 'session.v3.jsonl.zstd', [header('x', at(0)), ...Array.from({ length: 20 }, (_, i) => dshRow(i, 1, i + 1, at(Math.floor(i / 3)))), dshRow(3, 1, 500, at(1, 5))], at(7))
  dsh('y', 'session.jsonl.zstd', [header('y', at(2)), dshRow(1, 1, 7, at(2)), dshRow(2, 1, 8, at(5))], at(5))
  dsh('y', 'session.v3.jsonl.zstd', [header('y', at(4)), dshRow(1, 1, 9, at(4))], at(6))
  return root
}

const SCANNERS = {
  claude: (root) => (start, end, deps) => scanClaudeLogs(start, end, { homeDir: root, env: {}, strictScan: true, ...deps }),
  codex: (root) => (start, end, deps) => scanCodexLogs(start, end, { homeDir: root, env: {}, strictScan: true, ...deps }),
  agy: (root) => (start, end, deps) => scanAgyLogs(start, end, { homeDir: root, strictScan: true, ...deps }),
  dsh: (root) => (start, end, deps) => scanDshLogsInProcess(start, end, { homeDir: root, strictScan: true, ...deps }),
}

/** 数每份文件被打开几次 */
function countOpens() {
  const opened = new Map()
  const note = (file) => { if (/\.jsonl(\.zstd)?$/.test(String(file))) opened.set(String(file), (opened.get(String(file)) || 0) + 1) }
  const spy = (target, name) => { const real = target[name]; return vi.spyOn(target, name).mockImplementation((file, ...rest) => { note(file); return real.call(target, file, ...rest) }) }
  for (const name of ['open', 'readFile']) spy(promises, name)
  for (const name of ['readFileSync', 'openSync', 'createReadStream']) spy(fs, name)
  return opened
}

afterEach(() => vi.restoreAllMocks())

describe.each(Object.keys(SCANNERS))('逐天取 %s', (source) => {
  it('十天、两轮、换窗口：和每天从头扫逐条一样，每份文件只打开一次', async () => {
    const scan = SCANNERS[source](home())
    const fresh = []
    for (const [start, end] of DAYS) fresh.push(await scan(start, end, {}))
    expect(fresh.flat().length).toBeGreaterThan(10)

    const fileRecords = createFileRecordsRegistry()
    const opened = countOpens()
    for (const order of [[...DAYS.keys()].reverse(), [...DAYS.keys()]]) {
      const windowContext = createLogScanWindowContext(DAYS[0][0], { fileRecords })
      for (const day of order) expect(await scan(...DAYS[day], { windowContext })).toEqual(fresh[day])
    }
    expect(opened.size).toBeGreaterThan(1)
    for (const [file, times] of opened) {
      // 同一会话拆成两份的 Codex 记录要整组接着算累计数：每个窗口各读一遍，外加单独出现那天的一遍
      if (/rollout-[bc]-/.test(file)) expect(times).toBeLessThanOrEqual(3)
      // DSH 先看一眼文件开头（会话什么时候建的），再整份读一遍
      else expect([path.basename(file), times]).toEqual([path.basename(file), source === 'dsh' ? 2 : 1])
    }
  })

  it('文件又写了新内容：下一个窗口读到新的', async () => {
    const root = home()
    const scan = SCANNERS[source](root)
    const fileRecords = createFileRecordsRegistry()
    const read = (deps) => scan(...DAYS[7], deps)
    const before = await read({ windowContext: createLogScanWindowContext(DAYS[0][0], { fileRecords }) })
    const target = {
      claude: [path.join(root, '.claude/projects/-Users-demo-app/long.jsonl'), lines([claudeRow('new', 1234, at(7, 9))])],
      codex: [path.join(root, `.codex/sessions/2026/11/02/rollout-a-${uuid(1)}.jsonl`), lines([codexCount(9000, at(7, 9))])],
      agy: [path.join(root, '.gemini/antigravity-cli/brain/one/.system_generated/logs/transcript_full.jsonl'), lines([agyRow(77, 1234, at(7, 9))])],
      dsh: [path.join(root, '.dsh/sessions/--demo--/session-x/session.v3.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(JSON.stringify(dshRow(77, 1, 1234, at(7, 9))) + '\n'))],
    }[source]
    fs.appendFileSync(...target)
    const after = await read({ windowContext: createLogScanWindowContext(DAYS[0][0], { fileRecords }) })
    expect(after).toHaveLength(before.length + 1)
    expect(after).toEqual(await read({}))
  })
})

it('记得太多时丢掉最早的明细，再要到时重读，数不变', async () => {
  const scan = SCANNERS.claude(home())
  const fileRecords = createFileRecordsRegistry({ maxRows: 6 })
  const windowContext = createLogScanWindowContext(DAYS[0][0], { fileRecords })
  for (const [start, end] of DAYS) expect(await scan(start, end, { windowContext })).toEqual(await scan(start, end, {}))
})
