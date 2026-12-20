/* @vitest-environment node */
/**
 * agy 用量扫描器测试
 *
 * 全部使用 os.tmpdir() 下的临时假数据，不读真实 ~/.gemini。
 *
 * @module tests/harness/agyScan
 */

import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  agyRoots,
  agyStatus,
  scanAgyLogs,
  findEarliestAgyDate,
} = require('../../electron/services/usageLogScan/agy.js')

const START = new Date('2026-01-01T00:00:00.000Z')
const END = new Date('2026-01-02T00:00:00.000Z')

function makeHome() {
  return tempDir('agy-scan-')
}

function brainRoot(home) {
  return path.join(home, '.gemini', 'antigravity-cli', 'brain')
}

function usageLine({
  createdAt = '2026-01-01T00:00:00.000Z',
  model = 'gemini-helium-high',
  input = 0,
  output = 0,
  cacheRead = 0,
  stepIndex = 0,
} = {}) {
  return JSON.stringify({
    created_at: createdAt,
    model,
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cacheRead,
    step_index: stepIndex,
  })
}

function writeTranscript(home, conv, lines, { copies = false } = {}) {
  const logDir = path.join(brainRoot(home), conv, '.system_generated', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const filePath = path.join(logDir, 'transcript_full.jsonl')
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`)

  if (copies) {
    const copyContent = `${lines.join('\n')}\n`
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), copyContent)
    fs.mkdirSync(path.join(logDir, 'chunks'), { recursive: true })
    fs.writeFileSync(path.join(logDir, 'chunks', 'part-000.jsonl'), copyContent)
  }

  return filePath
}

function depsFor(home, overrides = {}) {
  return { homeDir: home, env: {}, ...overrides }
}

describe('agyRoots / agyStatus', () => {
  it('用 path.win32 拼出 Windows 根目录', () => {
    expect(
      agyRoots({
        homeDir: 'C:\\Users\\x',
        env: {},
        pathImpl: path.win32,
      })
    ).toEqual(['C:\\Users\\x\\.gemini\\antigravity-cli\\brain'])
  })

  it('根目录不存在返回 missing，存在且是目录返回 present', async () => {
    const home = makeHome()
    await expect(agyStatus(depsFor(home))).resolves.toBe('missing')

    fs.mkdirSync(brainRoot(home), { recursive: true })
    await expect(agyStatus(depsFor(home))).resolves.toBe('present')
  })

  it('根目录检查遇到非 ENOENT 错误时抛出', async () => {
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fsPromises = {
      stat: vi.fn(async () => { throw eacces }),
    }
    await expect(
      agyStatus({ homeDir: '/fake/home', env: {}, fsPromises })
    ).rejects.toThrow('permission denied')
  })
})

describe('scanAgyLogs', () => {
  it('根目录不存在返回空数组', async () => {
    const home = makeHome()
    await expect(scanAgyLogs(START, END, depsFor(home))).resolves.toEqual([])
  })

  it('解析用量行并转成统一记录形状与口径', async () => {
    const home = makeHome()
    writeTranscript(home, 'conv-1', [
      JSON.stringify({ type: 'USER_INPUT', content: 'fake' }),
      usageLine({
        createdAt: '2026-01-01T08:00:00.000Z',
        model: 'gemini-helium-high',
        input: 120,
        output: 30,
        cacheRead: 800,
        stepIndex: 1,
      }),
      usageLine({
        createdAt: '2026-01-01T09:00:00.000Z',
        model: 'gemini-neon-xhigh',
        input: 10,
        output: 2,
        cacheRead: 200,
        stepIndex: 2,
      }),
      usageLine({
        createdAt: '2026-01-01T10:00:00.000Z',
        model: 'gemini-carbon-low',
        input: 3,
        output: 4,
        cacheRead: 5,
        stepIndex: 3,
      }),
    ])

    const records = await scanAgyLogs(START, END, depsFor(home))

    expect(records).toEqual([
      {
        timestamp: '2026-01-01T08:00:00.000Z',
        model: 'gemini-helium',
        provider: 'google',
        input: 120,
        output: 30,
        cacheRead: 800,
        cacheCreate: 0,
        sessionId: 'conv-1',
        messageId: 'agy:conv-1:1',
        project: null,
      },
      {
        timestamp: '2026-01-01T09:00:00.000Z',
        model: 'gemini-neon',
        provider: 'google',
        input: 10,
        output: 2,
        cacheRead: 200,
        cacheCreate: 0,
        sessionId: 'conv-1',
        messageId: 'agy:conv-1:2',
        project: null,
      },
      {
        timestamp: '2026-01-01T10:00:00.000Z',
        model: 'gemini-carbon',
        provider: 'google',
        input: 3,
        output: 4,
        cacheRead: 5,
        cacheCreate: 0,
        sessionId: 'conv-1',
        messageId: 'agy:conv-1:3',
        project: null,
      },
    ])
  })

  it('时间窗口 start 含、end 不含', async () => {
    const home = makeHome()
    const start = new Date('2026-01-01T01:00:00.000Z')
    const end = new Date('2026-01-01T02:00:00.000Z')
    writeTranscript(home, 'conv-boundary', [
      usageLine({ createdAt: new Date(start.getTime() - 1).toISOString(), stepIndex: 1 }),
      usageLine({ createdAt: start.toISOString(), stepIndex: 2 }),
      usageLine({ createdAt: new Date(end.getTime() - 1).toISOString(), stepIndex: 3 }),
      usageLine({ createdAt: end.toISOString(), stepIndex: 4 }),
      usageLine({ createdAt: new Date(end.getTime() + 1).toISOString(), stepIndex: 5 }),
    ])

    const records = await scanAgyLogs(start, end, depsFor(home))

    expect(records.map((record) => record.messageId)).toEqual([
      'agy:conv-boundary:2',
      'agy:conv-boundary:3',
    ])
  })

  it('同一 step_index 保留最后一条，副本 transcript.jsonl 与 chunks 不读', async () => {
    const home = makeHome()
    const mainLines = [
      usageLine({ createdAt: '2026-01-01T08:00:00.000Z', input: 1, stepIndex: 1 }),
      usageLine({ createdAt: '2026-01-01T08:00:01.000Z', input: 99, output: 7, cacheRead: 50, stepIndex: 1 }),
    ]
    writeTranscript(home, 'conv-dedup', mainLines)
    const logDir = path.join(brainRoot(home), 'conv-dedup', '.system_generated', 'logs')
    const copyLines = [
      usageLine({ createdAt: '2026-01-01T08:00:00.000Z', input: 500, stepIndex: 1 }),
      usageLine({ createdAt: '2026-01-01T08:00:02.000Z', input: 600, stepIndex: 2 }),
    ]
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), `${copyLines.join('\n')}\n`)
    fs.mkdirSync(path.join(logDir, 'chunks'), { recursive: true })
    fs.writeFileSync(path.join(logDir, 'chunks', 'part-000.jsonl'), `${copyLines.join('\n')}\n`)

    const records = await scanAgyLogs(START, END, depsFor(home))

    expect(records).toHaveLength(1)
    expect(records[0].messageId).toBe('agy:conv-dedup:1')
    expect(records[0].input).toBe(99)
    expect(records[0].output).toBe(7)
    expect(records[0].cacheRead).toBe(50)
  })

  it('坏行和字段缺失静默跳过', async () => {
    const home = makeHome()
    writeTranscript(home, 'conv-bad', [
      '{not valid json',
      JSON.stringify({ input_tokens: 10, output_tokens: 2, step_index: 1 }),
      JSON.stringify({ created_at: '2026-01-01T08:00:00.000Z', model: 'x', output_tokens: 2, step_index: 2 }),
      JSON.stringify({ created_at: '2026-01-01T08:00:00.000Z', model: 'x', input_tokens: null, output_tokens: 2, step_index: 3 }),
      JSON.stringify({ created_at: '2026-01-01T08:00:00.000Z', model: 'x', input_tokens: 5, step_index: 4 }),
      usageLine({ createdAt: '2026-01-01T08:00:00.000Z', input: 7, output: 8, cacheRead: 9, stepIndex: 10 }),
    ])

    const records = await scanAgyLogs(START, END, depsFor(home))

    expect(records).toHaveLength(1)
    expect(records[0].messageId).toBe('agy:conv-bad:10')
    expect(records[0].input).toBe(7)
  })

  it('strictScan 下文件读不了会抛，非 strict 吞掉并返回能读到的', async () => {
    const home = makeHome()
    const transcript = writeTranscript(home, 'conv-strict', [
      usageLine({ createdAt: '2026-01-01T08:00:00.000Z', input: 5, stepIndex: 1 }),
    ])
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fsPromises = {
      readdir: (...args) => fsp.readdir(...args),
      stat: (...args) => fsp.stat(...args),
      readFile: vi.fn(async (filePath, ...rest) => {
        if (filePath === transcript) throw eacces
        return fsp.readFile(filePath, ...rest)
      }),
    }

    await expect(
      scanAgyLogs(START, END, depsFor(home, { fsPromises, strictScan: true }))
    ).rejects.toThrow('permission denied')

    await expect(
      scanAgyLogs(START, END, depsFor(home, { fsPromises, strictScan: false }))
    ).resolves.toEqual([])
    expect(fsPromises.readFile).toHaveBeenCalled()
  })

  it('strictScan 下根目录读不了也抛错，非 strict 返回空数组', async () => {
    const home = makeHome()
    fs.mkdirSync(brainRoot(home), { recursive: true })
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fsPromises = {
      readdir: vi.fn(async () => { throw eacces }),
      stat: (...args) => fsp.stat(...args),
      readFile: (...args) => fsp.readFile(...args),
    }

    await expect(
      scanAgyLogs(START, END, depsFor(home, { fsPromises, strictScan: true }))
    ).rejects.toThrow('permission denied')
    await expect(
      scanAgyLogs(START, END, depsFor(home, { fsPromises, strictScan: false }))
    ).resolves.toEqual([])
  })

  it('mtime 早于窗口起点的文件跳过不读', async () => {
    const home = makeHome()
    const filePath = writeTranscript(home, 'conv-mtime', [
      usageLine({ createdAt: '2026-01-01T08:00:00.000Z', input: 5, stepIndex: 1 }),
    ])
    const oldTime = new Date('2025-12-01T00:00:00.000Z')
    fs.utimesSync(filePath, oldTime, oldTime)

    await expect(scanAgyLogs(START, END, depsFor(home))).resolves.toEqual([])
  })
})

describe('findEarliestAgyDate', () => {
  it('返回北京日期（UTC 16:30 跨到北京次日）', async () => {
    const home = makeHome()
    writeTranscript(home, 'conv-date', [
      usageLine({ createdAt: '2026-01-01T16:30:00.000Z', stepIndex: 1 }),
      usageLine({ createdAt: '2026-01-01T17:00:00.000Z', stepIndex: 2 }),
    ])

    await expect(findEarliestAgyDate(depsFor(home))).resolves.toBe('2026-01-02')
  })

  it('没有用量记录时返回 null', async () => {
    const home = makeHome()
    fs.mkdirSync(brainRoot(home), { recursive: true })
    await expect(findEarliestAgyDate(depsFor(home))).resolves.toBeNull()
  })
})
describe('没写模型名的步骤（Astra 1-1）', () => {
  it('CHECKPOINT / DONE 这类有正用量、没模型名的步骤照样计入，模型记 unknown', async () => {
    const home = makeHome()
    const noModel = JSON.stringify({ created_at: '2026-01-01T02:00:00.000Z', type: 'CHECKPOINT', input_tokens: 7, output_tokens: 8, cache_read_tokens: 9, step_index: 5 })
    writeTranscript(home, 'conv-x', [usageLine({ input: 1, stepIndex: 1 }), noModel])
    const records = await scanAgyLogs(START, END, depsFor(home))
    expect(records).toHaveLength(2)
    expect(records.find((r) => r.messageId === 'agy:conv-x:5')).toMatchObject({ model: 'unknown', input: 7, output: 8, cacheRead: 9 })
  })
})

describe('大 transcript（20 万步）不爆栈', () => {
  it('单文件 20 万条：解析与缓存命中都逐条合并，不抛错且条数正确', async () => {
    const home = makeHome()
    const count = 200000
    const lines = new Array(count)
    for (let i = 0; i < count; i += 1) {
      lines[i] = `{"created_at":"2026-01-01T08:00:00.000Z","model":"gemini-helium-high","input_tokens":1,"output_tokens":1,"cache_read_tokens":1,"step_index":${i + 1}}`
    }
    writeTranscript(home, 'conv-large', lines)

    const first = await scanAgyLogs(START, END, depsFor(home))
    expect(first).toHaveLength(count)
    expect(first[0].messageId).toBe('agy:conv-large:1')
    expect(first[count - 1].messageId).toBe(`agy:conv-large:${count}`)

    // 第二次走 parsedCache 命中路径（entries.push(...hit)）
    const second = await scanAgyLogs(START, END, depsFor(home))
    expect(second).toHaveLength(count)
    expect(second[0].messageId).toBe('agy:conv-large:1')
  }, 30000)
})
