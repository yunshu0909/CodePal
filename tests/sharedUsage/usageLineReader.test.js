/* @vitest-environment node */
/**
 * 快读和老读法逐条对照：跳过正文只能让它更快，取出来的用量一条都不能变。
 * 「老读法」是 3.0.2 的实现（逐行解析），留在这里只当对照。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const require = createRequire(import.meta.url)
const { readCandidateLines } = require('../../electron/logScanner')
const { forEachLine } = require('../../electron/usageLineReader')

/** 3.0.2 的 Codex 读法：readline 逐行，每行 JSON.parse */
async function oldCodex(file) {
  const reader = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf-8' }), crlfDelay: Infinity })
  const lines = []
  for await (const line of reader) {
    let data
    try { data = JSON.parse(line) } catch { continue }
    if (!data || typeof data !== 'object') continue
    const payload = data.payload
    let event
    if (data.type === 'turn_context') event = { type: data.type, payload: { model: payload?.model, cwd: payload?.cwd } }
    else if (data.type === 'session_meta') event = { type: data.type, payload: { forked_from_id: payload?.forked_from_id, model_provider: payload?.model_provider } }
    else if (data.type === 'event_msg' && payload?.type === 'token_count' && payload.info?.total_token_usage) {
      const u = payload.info.total_token_usage
      event = { type: data.type, timestamp: data.timestamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cached_input_tokens: u.cached_input_tokens, total_tokens: u.total_tokens } } } }
    }
    if (event) lines.push(JSON.stringify(event))
  }
  return lines
}

/** 最早的 Claude 读法：整份读进来，按 LF 切、去空行、取末尾 N 行再逐行解析 */
function oldClaude(file, limit) {
  const rows = fs.readFileSync(file, 'utf-8').split('\n').filter((line) => line.trim())
  return (limit > 0 ? rows.slice(-limit) : []).flatMap((raw) => {
    let data
    try { data = JSON.parse(raw) } catch { return [] }
    const message = data?.message
    if (!message?.usage) return []
    return [JSON.stringify({
      timestamp: data.timestamp || message.timestamp || null,
      cwd: typeof data.cwd === 'string' ? data.cwd : null,
      message: { id: typeof message.id === 'string' ? message.id : null, model: message.model, usage: message.usage },
    })]
  })
}

const count = (n, extra = '') => `{"timestamp":"2026-12-01T0${n % 9}:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":${n * 10},"cached_input_tokens":${n},"output_tokens":${n * 2},"total_tokens":${n * 12}}${extra}}}}`
const say = (text) => `{"timestamp":"2026-12-01T00:00:00.000Z","type":"response_item","payload":{"type":"message","content":${JSON.stringify(text)}}}`
const usage = (n, more = {}) => JSON.stringify({ type: 'assistant', cwd: '/Users/demo/a', timestamp: '2026-12-01T00:00:00.000Z', message: { id: `m${n}`, model: 'claude-opus-4-6', content: [{ type: 'text', text: `第 ${n} 句` }], usage: { input_tokens: n, output_tokens: n + 1 } }, ...more })

const CODEX = {
  平常的一份: [`{"timestamp":"2026-12-01T00:00:00.000Z","type":"session_meta","payload":{"id":"x","model_provider":"openai","instructions":"很长"}}`, `{"timestamp":"2026-12-01T00:00:00.000Z","type":"turn_context","payload":{"cwd":"/a/b","model":"gpt-6"}}`, say('hello'), count(1), count(2)].join('\n') + '\n',
  正文里抄着计量事件: [say(count(9)), say('"token_count" turn_context session_meta'), count(1)].join('\n') + '\n',
  正文里带回车和行分隔符: [say('甲\u2028乙\u2029丙'), `{"timestamp":"2026-12-01T00:00:00.000Z","type":"turn_context","payload":{"cwd":"/a/甲\u2028乙","model":"gpt-6"}}`, count(1)].join('\n') + '\n',
  Windows换行和单独回车: [count(1), count(2)].join('\r\n') + '\r' + count(3) + '\r\n',
  字段顺序不一样: [`{"type":"event_msg","timestamp":"2026-12-01T00:00:00.000Z","payload":{"info":{"total_token_usage":{"input_tokens":5}},"type":"token_count"}}`, `{"timestamp":"2026-12-01T00:00:00.000Z","type":"event_msg","payload":{"info":{"total_token_usage":{"input_tokens":6}},"type":"token_count"}}`, ` {"timestamp": "2026-12-01T00:00:00.000Z", "type": "turn_context", "payload": {"model": "gpt-6"}}`].join('\n'),
  键名用转义拼出来: [`{"timestamp":"2026-12-01T00:00:00.000Z","type":"\\u0074urn_context","payload":{"model":"gpt-6"}}`, count(1).replace('token_count', 'token\\u005fcount')].join('\n'),
  没有额度的计量行和坏行: [`{"timestamp":"2026-12-01T00:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":null}}`, count(1).slice(0, -5), '', '   ', 'null', '[]', count(2)].join('\n'),
  文件头带BOM_末尾没换行: '\ufeff' + count(1) + '\n' + count(2),
  别的事件: [`{"timestamp":"2026-12-01T00:00:00.000Z","type":"event_msg","payload":{"type":"agent_message","message":"token_count"}}`, `{"timestamp":"2026-12-01T00:00:00.000Z","type":"compacted","payload":{"message":"x"}}`, count(4)].join('\n'),
  一行比一次读的还长: [say('长'.repeat(700_000)), count(1), say('x'.repeat(3_000_000)), count(2)].join('\n') + '\n',
  空文件: '',
}
const CLAUDE = {
  平常的一份: [`{"type":"summary","summary":"x"}`, `{"type":"user","message":{"role":"user","content":"usage 是什么"}}`, usage(1), usage(2)].join('\n') + '\n',
  正文里抄着用量: [`{"type":"user","message":{"role":"user","content":${JSON.stringify(usage(9))}}}`, usage(1)].join('\n'),
  键名用转义拼出来: [usage(1).replace('"usage"', '"us\\u0061ge"'), usage(2)].join('\n'),
  字段之间有回车: usage(1).replace(',"message"', ',\r"message"') + '\n' + usage(2) + '\n',
  带控制字符的工具输出: [`{"type":"user","message":{"content":"\\u001b[31m红\\u001b[0m"}}`, usage(1)].join('\n'),
  空行和空白行: ['', '   ', '\t', '\u00a0', usage(1), '\u3000', usage(2), ''].join('\n'),
  时间写在消息里: JSON.stringify({ message: { timestamp: '2026-12-02T00:00:00.000Z', id: 7, usage: { input_tokens: 1 } } }),
  用量是空的_或在别处: [`{"message":{"usage":null}}`, `{"message":{"usage":0}}`, `{"toolUseResult":{"usage":{"input_tokens":9}},"message":{"content":"x"}}`, usage(3)].join('\n'),
  一行比一次读的还长: [`{"type":"user","message":{"content":"${'字'.repeat(900_000)}"}}`, usage(1), usage(2, { extra: 'y'.repeat(2_000_000) })].join('\n'),
  空文件: '',
}

describe('用量日志快读', () => {
  let dir
  const write = (name, body) => {
    const file = path.join(dir, `${name}.jsonl`)
    fs.writeFileSync(file, body)
    return file
  }
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-line-')) })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  for (const [name, body] of Object.entries(CODEX)) {
    it(`Codex · ${name}：和逐行解析一条不差`, async () => {
      const file = write(`codex-${name}`, body)
      const expected = await oldCodex(file)
      expect(await readCandidateLines({ path: file }, { codexUsageOnly: true })).toEqual(expected)
      if (!['空文件', '键名用转义拼出来'].includes(name)) expect(expected.length).toBeGreaterThan(0)
    })
  }
  for (const [name, body] of Object.entries(CLAUDE)) {
    it(`Claude · ${name}：和整份读逐行解析一条不差`, async () => {
      const file = write(`claude-${name}`, body)
      expect(await readCandidateLines({ path: file }, { claudeUsageOnly: true })).toEqual(oldClaude(file, 10000))
    })
  }
  it('Claude 只看末尾 N 个非空行：没有用量的行也占位置', async () => {
    const rows = []
    for (let n = 0; n < 60; n += 1) rows.push(n % 3 ? `{"type":"user","message":{"content":"第 ${n} 行"}}` : usage(n), n % 7 ? null : '')
    const file = write('claude-末尾', rows.filter((row) => row !== null).join('\n'))
    for (const limit of [0, 1, 2, 7, 20, 59, 60, 61, 500]) {
      expect(await readCandidateLines({ path: file }, { claudeUsageOnly: true, maxLinesPerFile: limit })).toEqual(oldClaude(file, limit))
    }
  })
  it('读不到文件照旧抛错，不当成没有用量', async () => {
    for (const option of [{ codexUsageOnly: true }, { claudeUsageOnly: true }]) {
      await expect(readCandidateLines({ path: path.join(dir, '没有这个.jsonl') }, option)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })
  it('切行：跨块、超长行、末尾没换行都不丢字节', async () => {
    const lines = ['a', '', 'b'.repeat((1 << 20) - 3), 'c', '好'.repeat(500_000), 'd']
    const file = write('切行', lines.join('\n'))
    const got = []
    await forEachLine(file, (buffer, start, end) => got.push(buffer.toString('utf8', start, end)))
    expect(got).toEqual(lines)
  })
})
