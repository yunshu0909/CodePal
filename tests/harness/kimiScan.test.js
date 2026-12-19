/* @vitest-environment node */
/**
 * Kimi Code 用量扫描器测试
 *
 * 用按官方包源码格式造的假数据，不读真实 ~/.kimi*。
 * 覆盖新版 context.append_loop_event/step.end 与旧版 StatusUpdate 两代格式。
 *
 * @module tests/harness/kimiScan
 */

import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  kimiRoots,
  kimiStatus,
  scanKimiLogs,
  findEarliestKimiDate,
} = require('../../electron/services/usageLogScan/kimi.js')

const START = new Date('2026-01-01T00:00:00.000Z')
const END = new Date('2026-02-01T00:00:00.000Z')

function makeHome() {
  return tempDir('kimi-scan-')
}

function writeWire(pathSegments, lines) {
  const filePath = path.join(...pathSegments)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`)
  return filePath
}

function newWire(root, relativeDir, lines) {
  return writeWire([root, 'sessions', ...relativeDir.split('/'), 'wire.jsonl'], lines)
}

function oldWire(root, relativeDir, lines) {
  return writeWire([root, 'sessions', ...relativeDir.split('/'), 'wire.jsonl'], lines)
}

function newUsageLine({
  timeMs,
  uuid = 'evt-1',
  model,
  usage = {},
  includeUuid = true,
  type = 'context.append_loop_event',
} = {}) {
  const event = {
    type: 'step.end',
    turnId: '1',
    step: 1,
    usage,
  }
  if (includeUuid) event.uuid = uuid
  if (model !== undefined) event.model = model
  return JSON.stringify({
    type,
    agentId: 'main',
    event,
    time: timeMs,
  })
}

function oldUsageLine({ timestampSeconds, tokenUsage = {}, messageId = 'old-msg-1', usage = true } = {}) {
  const payload = {}
  if (usage) payload.token_usage = tokenUsage
  if (messageId !== null && messageId !== undefined) payload.message_id = messageId
  return JSON.stringify({
    timestamp: timestampSeconds,
    message: {
      type: 'StatusUpdate',
      payload,
    },
  })
}

function depsFor(home, overrides = {}) {
  return { homeDir: home, env: {}, ...overrides }
}

describe('kimiRoots / kimiStatus', () => {
  it('用 path.win32 拼出两代 Windows 根目录，env 覆盖生效', () => {
    expect(
      kimiRoots({
        homeDir: 'C:\\Users\\x',
        env: {},
        pathImpl: path.win32,
      })
    ).toEqual(['C:\\Users\\x\\.kimi-code', 'C:\\Users\\x\\.kimi'])

    expect(
      kimiRoots({
        homeDir: 'C:\\Users\\x',
        env: {
          KIMI_CODE_HOME: 'D:\\kimi-code-home',
          KIMI_SHARE_DIR: 'E:\\kimi-share',
        },
        pathImpl: path.win32,
      })
    ).toEqual(['D:\\kimi-code-home', 'E:\\kimi-share'])
  })

  it('新旧任一版本根目录存在返回 present，都不存在返回 missing，其他错误抛出', async () => {
    const home = makeHome()
    await expect(kimiStatus(depsFor(home))).resolves.toBe('missing')

    const oldRoot = path.join(home, '.kimi')
    fs.mkdirSync(oldRoot, { recursive: true })
    await expect(kimiStatus(depsFor(home))).resolves.toBe('present')

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    await expect(
      kimiStatus({
        homeDir: '/fake/home',
        env: {},
        fsPromises: { stat: vi.fn(async () => { throw eacces }) },
      })
    ).rejects.toThrow('permission denied')
  })
})

describe('scanKimiLogs 新版格式', () => {
  it('根目录不存在返回空数组', async () => {
    const home = makeHome()
    await expect(scanKimiLogs(START, END, depsFor(home))).resolves.toEqual([])
  })

  it('解析 context.append_loop_event / step.end 并转成统一记录形状与口径', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-10T08:00:00.000Z')
    newWire(newRoot, 'project-1/session-new/agents/main', [
      JSON.stringify({ type: 'metadata', min_protocol_version: '1.5' }),
      JSON.stringify({ type: 'profile.bind', agentId: 'main', modelAlias: 'kimi-k2-alias' }),
      newUsageLine({
        timeMs,
        uuid: 'evt-new-1',
        model: 'kimi-k3',
        usage: {
          inputOther: 11,
          output: 22,
          inputCacheRead: 33,
          inputCacheCreation: 44,
        },
      }),
      newUsageLine({
        timeMs: timeMs + 1000,
        uuid: 'evt-new-2',
        model: 'kimi-k3',
        usage: {
          inputOther: 1,
          output: 2,
          inputCacheCreation: 3,
        },
      }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))

    expect(records).toEqual([
      {
        timestamp: new Date(timeMs).toISOString(),
        model: 'kimi-k3',
        provider: 'moonshot',
        input: 11,
        output: 22,
        cacheRead: 33,
        cacheCreate: 44,
        sessionId: 'session-new',
        messageId: 'kimi:evt-new-1',
        project: null,
      },
      {
        timestamp: new Date(timeMs + 1000).toISOString(),
        model: 'kimi-k3',
        provider: 'moonshot',
        input: 1,
        output: 2,
        cacheRead: 0,
        cacheCreate: 3,
        sessionId: 'session-new',
        messageId: 'kimi:evt-new-2',
        project: null,
      },
    ])
  })

  it('同文件找不到模型名时用 profile.bind 的模型别名或 kimi-for-coding，缺 uuid 用路径+行号', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-11T08:00:00.000Z')

    const profileFile = newWire(newRoot, 'project-1/session-profile/agents/main', [
      JSON.stringify({ type: 'profile.bind', agentId: 'main', modelAlias: 'kimi-profile' }),
      newUsageLine({
        timeMs,
        uuid: 'evt-profile',
        usage: { inputOther: 1, output: 2, inputCacheCreation: 3 },
      }),
    ])
    expect(profileFile).toContain('session-profile')

    const fallbackFile = newWire(newRoot, 'project-1/session-fallback/agents/main', [
      newUsageLine({
        timeMs: timeMs + 1000,
        includeUuid: false,
        usage: { inputOther: 4, output: 5, inputCacheCreation: 6 },
      }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))
    const bySession = new Map(records.map((record) => [record.sessionId, record]))

    expect(records).toHaveLength(2)
    expect(bySession.get('session-profile').model).toBe('kimi-profile')
    expect(bySession.get('session-profile').messageId).toBe('kimi:evt-profile')

    const fallback = bySession.get('session-fallback')
    expect(fallback.model).toBe('kimi-for-coding')
    expect(fallback.messageId).toBe(`kimi:${fallbackFile}:1`)
  })

  it('时间窗口 start 含、end 不含', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const startMs = Date.parse('2026-01-01T01:00:00.000Z')
    const endMs = Date.parse('2026-01-01T02:00:00.000Z')
    newWire(newRoot, 'project-1/session-boundary/agents/main', [
      newUsageLine({ timeMs: startMs - 1, uuid: 'before', usage: { inputOther: 1, output: 1, inputCacheCreation: 0 } }),
      newUsageLine({ timeMs: startMs, uuid: 'at-start', usage: { inputOther: 1, output: 1, inputCacheCreation: 0 } }),
      newUsageLine({ timeMs: endMs - 1, uuid: 'before-end', usage: { inputOther: 1, output: 1, inputCacheCreation: 0 } }),
      newUsageLine({ timeMs: endMs, uuid: 'at-end', usage: { inputOther: 1, output: 1, inputCacheCreation: 0 } }),
      newUsageLine({ timeMs: endMs + 1, uuid: 'after', usage: { inputOther: 1, output: 1, inputCacheCreation: 0 } }),
    ])

    const records = await scanKimiLogs(new Date(startMs), new Date(endMs), depsFor(home))
    expect(records.map((record) => record.messageId)).toEqual([
      'kimi:at-start',
      'kimi:before-end',
    ])
  })

  it('同 messageId 去重保留最后一条，非 wire.jsonl 文件不计入', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-12T08:00:00.000Z')
    newWire(newRoot, 'project-1/session-dedup/agents/main', [
      newUsageLine({ timeMs, uuid: 'same-uuid', usage: { inputOther: 1, output: 2, inputCacheCreation: 3 } }),
      newUsageLine({ timeMs, uuid: 'same-uuid', usage: { inputOther: 99, output: 88, inputCacheCreation: 77 } }),
    ])
    writeWire([newRoot, 'sessions', 'project-1', 'session-dedup', 'agents', 'main', 'other.jsonl'], [
      newUsageLine({ timeMs, uuid: 'other-file', usage: { inputOther: 500, output: 500, inputCacheCreation: 500 } }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))
    expect(records).toHaveLength(1)
    expect(records[0].messageId).toBe('kimi:same-uuid')
    expect(records[0].input).toBe(99)
    expect(records[0].output).toBe(88)
    expect(records[0].cacheCreate).toBe(77)
  })

  it('坏行和字段缺失静默跳过', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-13T08:00:00.000Z')
    newWire(newRoot, 'project-1/session-bad/agents/main', [
      '{not valid json',
      JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', uuid: 'no-time', usage: { inputOther: 1, output: 2 } } }),
      JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', uuid: 'no-usage' }, time: timeMs }),
      JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', uuid: 'no-input', usage: { output: 2, inputCacheCreation: 0 } }, time: timeMs }),
      JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', uuid: 'tool' }, time: timeMs }),
      newUsageLine({ timeMs, uuid: 'good', usage: { inputOther: 5, output: 6, inputCacheCreation: 7 } }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))
    expect(records).toHaveLength(1)
    expect(records[0].messageId).toBe('kimi:good')
    expect(records[0].input).toBe(5)
  })
})

describe('scanKimiLogs 旧版格式', () => {
  it('读旧版 StatusUpdate token_usage 与 timestamp 秒时间字段', async () => {
    const home = makeHome()
    const oldRoot = path.join(home, '.kimi')
    const timestampSeconds = 1734567890.5
    oldWire(oldRoot, 'workdir-hash/session-old', [
      JSON.stringify({ type: 'metadata', protocol_version: '1' }),
      JSON.stringify({
        timestamp: timestampSeconds,
        message: { type: 'TurnBegin', payload: { user_input: 'fake' } },
      }),
      oldUsageLine({
        timestampSeconds,
        messageId: 'old-msg-1',
        tokenUsage: {
          input_other: 5,
          output: 6,
          input_cache_read: 7,
          input_cache_creation: 8,
        },
      }),
      oldUsageLine({
        timestampSeconds: timestampSeconds + 1,
        messageId: 'old-msg-2',
        usage: false,
      }),
    ])

    const start = new Date((timestampSeconds - 1) * 1000)
    const end = new Date((timestampSeconds + 5) * 1000)
    const records = await scanKimiLogs(start, end, depsFor(home))

    expect(records).toEqual([
      {
        timestamp: new Date(timestampSeconds * 1000).toISOString(),
        model: 'kimi-for-coding',
        provider: 'moonshot',
        input: 5,
        output: 6,
        cacheRead: 7,
        cacheCreate: 8,
        sessionId: 'session-old',
        messageId: 'kimi:old-msg-1',
        project: null,
      },
    ])
  })

  it('旧版时间窗口 start 含、end 不含', async () => {
    const home = makeHome()
    const oldRoot = path.join(home, '.kimi')
    const startSeconds = 1767229200 // 2026-01-01T01:00:00.000Z
    oldWire(oldRoot, 'workdir-hash/session-old-boundary', [
      oldUsageLine({ timestampSeconds: startSeconds - 1, messageId: 'old-before', tokenUsage: { input_other: 1, output: 0, input_cache_read: 0, input_cache_creation: 0 } }),
      oldUsageLine({ timestampSeconds: startSeconds, messageId: 'old-start', tokenUsage: { input_other: 1, output: 0, input_cache_read: 0, input_cache_creation: 0 } }),
      oldUsageLine({ timestampSeconds: startSeconds + 3600, messageId: 'old-end', tokenUsage: { input_other: 1, output: 0, input_cache_read: 0, input_cache_creation: 0 } }),
    ])

    const records = await scanKimiLogs(
      new Date(startSeconds * 1000),
      new Date((startSeconds + 3600) * 1000),
      depsFor(home)
    )
    expect(records.map((record) => record.messageId)).toEqual(['kimi:old-start'])
  })

  it('旧版同 message_id 去重保留最后一条', async () => {
    const home = makeHome()
    const oldRoot = path.join(home, '.kimi')
    const timestampSeconds = 1767229200
    oldWire(oldRoot, 'workdir-hash/session-old-dedup', [
      oldUsageLine({ timestampSeconds, messageId: 'dup', tokenUsage: { input_other: 1, output: 2, input_cache_read: 3, input_cache_creation: 4 } }),
      oldUsageLine({ timestampSeconds: timestampSeconds + 1, messageId: 'dup', tokenUsage: { input_other: 10, output: 20, input_cache_read: 30, input_cache_creation: 40 } }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))
    expect(records).toHaveLength(1)
    expect(records[0].input).toBe(10)
    expect(records[0].output).toBe(20)
    expect(records[0].cacheRead).toBe(30)
    expect(records[0].cacheCreate).toBe(40)
  })

  it('两代格式（新版根与旧版根）同一次扫描都能读出', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const oldRoot = path.join(home, '.kimi')
    const newTimeMs = Date.parse('2026-01-15T08:00:00.000Z')
    const oldTimestampSeconds = 1768464000 // 2026-01-15T08:00:00.000Z

    newWire(newRoot, 'project-1/session-both-new/agents/main', [
      newUsageLine({ timeMs: newTimeMs, uuid: 'both-new', usage: { inputOther: 1, output: 2, inputCacheRead: 3, inputCacheCreation: 4 } }),
    ])
    oldWire(oldRoot, 'workdir-hash/session-both-old', [
      oldUsageLine({
        timestampSeconds: oldTimestampSeconds,
        messageId: 'both-old',
        tokenUsage: { input_other: 5, output: 6, input_cache_read: 7, input_cache_creation: 8 },
      }),
    ])

    const records = await scanKimiLogs(START, END, depsFor(home))
    expect(records.map((record) => record.messageId).sort()).toEqual(['kimi:both-new', 'kimi:both-old'])
  })
})

describe('scanKimiLogs 错误处理与 mtime', () => {
  it('strictScan 下文件读不了会抛，非 strict 吞掉并返回能读到的', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-16T08:00:00.000Z')
    const badFile = newWire(newRoot, 'project-1/session-bad-read/agents/main', [
      newUsageLine({ timeMs, uuid: 'bad-read', usage: { inputOther: 1, output: 2, inputCacheCreation: 3 } }),
    ])
    newWire(newRoot, 'project-1/session-good-read/agents/main', [
      newUsageLine({ timeMs: timeMs + 1, uuid: 'good-read', usage: { inputOther: 4, output: 5, inputCacheCreation: 6 } }),
    ])

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fsPromises = {
      readdir: (...args) => fsp.readdir(...args),
      stat: (...args) => fsp.stat(...args),
      readFile: vi.fn(async (filePath, ...rest) => {
        if (filePath === badFile) throw eacces
        return fsp.readFile(filePath, ...rest)
      }),
    }

    await expect(
      scanKimiLogs(START, END, depsFor(home, { fsPromises, strictScan: true }))
    ).rejects.toThrow('permission denied')

    const records = await scanKimiLogs(
      START,
      END,
      depsFor(home, { fsPromises, strictScan: false })
    )
    expect(records.map((record) => record.messageId)).toEqual(['kimi:good-read'])
  })

  it('mtime 早于窗口起点的文件跳过不读', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const timeMs = Date.parse('2026-01-17T08:00:00.000Z')
    const filePath = newWire(newRoot, 'project-1/session-mtime/agents/main', [
      newUsageLine({ timeMs, uuid: 'mtime', usage: { inputOther: 1, output: 2, inputCacheCreation: 3 } }),
    ])
    const oldTime = new Date('2025-12-01T00:00:00.000Z')
    fs.utimesSync(filePath, oldTime, oldTime)

    await expect(scanKimiLogs(START, END, depsFor(home))).resolves.toEqual([])
  })
})

describe('findEarliestKimiDate', () => {
  it('返回北京日期（UTC 16:30 跨到北京次日）', async () => {
    const home = makeHome()
    const newRoot = path.join(home, '.kimi-code')
    const utc1630 = Date.parse('2026-01-01T16:30:00.000Z')
    newWire(newRoot, 'project-1/session-date/agents/main', [
      newUsageLine({ timeMs: utc1630, uuid: 'date-1', usage: { inputOther: 1, output: 2, inputCacheCreation: 3 } }),
      newUsageLine({ timeMs: utc1630 + 3600000, uuid: 'date-2', usage: { inputOther: 1, output: 2, inputCacheCreation: 3 } }),
    ])

    await expect(findEarliestKimiDate(depsFor(home))).resolves.toBe('2026-01-02')
  })

  it('旧版秒时间也参与最早日期，没有用量记录时返回 null', async () => {
    const home = makeHome()
    const oldRoot = path.join(home, '.kimi')
    const utc1630Seconds = Date.parse('2026-01-01T16:30:00.000Z') / 1000
    oldWire(oldRoot, 'workdir-hash/session-old-date', [
      oldUsageLine({
        timestampSeconds: utc1630Seconds,
        messageId: 'old-date',
        tokenUsage: { input_other: 1, output: 2, input_cache_read: 3, input_cache_creation: 4 },
      }),
    ])

    await expect(findEarliestKimiDate(depsFor(home))).resolves.toBe('2026-01-02')

    const emptyHome = makeHome()
    await expect(findEarliestKimiDate(depsFor(emptyHome))).resolves.toBeNull()
  })
})