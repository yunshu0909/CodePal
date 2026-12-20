/* @vitest-environment node */
/**
 * Crewdeck 额外会话日志根目录（dsh / Claude）：
 * - 假 HOME 下同时读取 ~/.dsh、Crewdeck dsh-home 与 DSH_HOME
 * - 同一 session id 出现在两个根目录时只算一次
 * - Claude 额外读取 Crewdeck 模型接入的 claude-home/projects
 * - Windows 用 APPDATA 推导 Crewdeck 目录（platform 可注入）
 * - 最早日探测也使用同一组根目录
 *
 * 全部用临时假 HOME，不读真实用户目录。
 * @module tests/crewdeckRoots
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { tempDir } from './helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  scanDshLogsInProcess,
  scanClaudeLogs,
  findEarliestLogDate,
} = require('../electron/services/usageLogScanService')
const {
  dshSessionsDirs,
  claudeProjectsDirs,
} = require('../electron/platform/toolPaths')

const DAY_START = new Date('2026-12-17T00:00:00+08:00')
const DAY_END = new Date('2026-12-18T00:00:00+08:00')

/** 在指定 sessions 根目录写一份真实 zstd DSH 会话日志 */
function writeDshLog(sessionsRoot, { folder, id, input, timeMs, model = 'deepseek-v4-flash', cwd = '/Users/u/Documents/proj-a' }) {
  const dir = path.join(sessionsRoot, '--Users-u-proj--', folder)
  fs.mkdirSync(dir, { recursive: true })
  const raw = [
    JSON.stringify({ type: 'session', version: 3, id, cwd, createdAt: timeMs }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 2,
      time: timeMs,
      data: {
        turn: 1,
        step: 1,
        message: { role: 'assistant', source: { provider: 'deepseek-official', model } },
        usage: { inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'session.v3.jsonl.zstd'), zstdCompressSync(Buffer.from(raw)))
}

/** 在指定 projects 根目录写一份 Claude JSONL 日志 */
function writeClaudeLog(projectsRoot, { folder = '-Users-u-proj', file = 'session.jsonl', entries }) {
  const dir = path.join(projectsRoot, folder)
  fs.mkdirSync(dir, { recursive: true })
  const lines = entries.map(({ timestamp, id, input, model = 'claude-opus-5' }) =>
    JSON.stringify({
      timestamp,
      cwd: '/Users/u/Documents/proj-a',
      message: {
        id,
        model,
        usage: { input_tokens: input, output_tokens: 0 },
      },
    })
  )
  fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n')
}

const sumInput = (records) => records.reduce((sum, record) => sum + (record.input || 0), 0)

describe('dsh 多个会话根目录', () => {
  it('假 HOME 里 ~/.dsh、Crewdeck dsh-home 和 DSH_HOME 三处用量都算进 dsh', async () => {
    const home = tempDir('roots-dsh-home-')
    const dshHome = tempDir('roots-dsh-env-')
    const timeMs = Date.parse('2026-12-17T10:00:00+08:00')

    writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-old', id: 'old', input: 100, timeMs })
    writeDshLog(
      path.join(home, 'Library', 'Application Support', 'Crewdeck', 'dsh', 'home', 'sessions'),
      { folder: 'session-crew', id: 'crew', input: 200, timeMs }
    )
    writeDshLog(path.join(dshHome, 'sessions'), { folder: 'session-env', id: 'env', input: 300, timeMs })

    const records = await scanDshLogsInProcess(DAY_START, DAY_END, {
      homeDir: home,
      env: { DSH_HOME: dshHome },
      platform: 'darwin',
    })

    expect(new Set(records.map((record) => record.sessionId))).toEqual(new Set(['old', 'crew', 'env']))
    expect(sumInput(records)).toBe(600)
  })

  it('同一 session id 出现在两个根目录时按 id 去重只算一次', async () => {
    const home = tempDir('roots-dsh-dup-')
    const timeMs = Date.parse('2026-12-17T10:00:00+08:00')

    writeDshLog(path.join(home, '.dsh', 'sessions'), { folder: 'session-dup-old', id: 'session-dup', input: 40, timeMs })
    writeDshLog(
      path.join(home, 'Library', 'Application Support', 'Crewdeck', 'dsh', 'home', 'sessions'),
      { folder: 'session-dup-crew', id: 'session-dup', input: 40, timeMs }
    )

    const records = await scanDshLogsInProcess(DAY_START, DAY_END, {
      homeDir: home,
      env: {},
      platform: 'darwin',
    })

    expect(records).toHaveLength(1)
    expect(sumInput(records)).toBe(40)
  })

  it('来源根目录组去重且包含 Crewdeck dsh-home', () => {
    const home = tempDir('roots-dsh-list-')
    const dirs = dshSessionsDirs({ homeDir: home, env: { DSH_HOME: path.join(home, '.dsh') }, platform: 'darwin' })
    expect(dirs).toEqual([
      path.join(home, '.dsh', 'sessions'),
      path.join(home, 'Library', 'Application Support', 'Crewdeck', 'dsh', 'home', 'sessions'),
    ])
  })
})

describe('Claude 多个会话根目录', () => {
  it('~/.claude/projects 与 Crewdeck 模型接入 claude-home/projects 两边都读到', async () => {
    const home = tempDir('roots-claude-home-')
    const ts = '2026-12-17T02:00:00.000Z'

    writeClaudeLog(path.join(home, '.claude', 'projects'), {
      entries: [{ timestamp: ts, id: 'msg-old', input: 10 }],
    })
    writeClaudeLog(
      path.join(home, 'Library', 'Application Support', 'Crewdeck', '模型接入', 'claude-home', 'projects'),
      { entries: [{ timestamp: ts, id: 'msg-crew', input: 20 }] }
    )

    const records = await scanClaudeLogs(DAY_START, DAY_END, {
      homeDir: home,
      env: {},
      platform: 'darwin',
    })

    expect(records.map((record) => record.messageId).sort()).toEqual(['msg-crew', 'msg-old'])
    expect(sumInput(records)).toBe(30)
  })

  it('最早日探测把 Crewdeck claude-home 也纳入', async () => {
    const home = tempDir('roots-claude-earliest-')
    const start = new Date('2026-12-01T00:00:00+08:00')
    const end = new Date('2026-12-31T00:00:00+08:00')

    writeClaudeLog(path.join(home, '.claude', 'projects'), {
      entries: [{ timestamp: '2026-12-17T02:00:00.000Z', id: 'msg-old', input: 10 }],
    })
    writeClaudeLog(
      path.join(home, 'Library', 'Application Support', 'Crewdeck', '模型接入', 'claude-home', 'projects'),
      { entries: [{ timestamp: '2026-12-10T02:00:00.000Z', id: 'msg-crew', input: 20 }] }
    )

    const earliest = await findEarliestLogDate({
      homeDir: home,
      env: {},
      platform: 'darwin',
      pathExistsFn: require('../electron/services/usageLogScan/common').pathExists,
    })
    expect(earliest).toBe('2026-12-10')

    // 该区间两端都能读到，避免只探测最早日却扫不到新目录
    const records = await scanClaudeLogs(start, end, { homeDir: home, env: {}, platform: 'darwin' })
    expect(sumInput(records)).toBe(30)
  })

  it('来源根目录组去重，CLAUDE_CONFIG_DIR 指向 Crewdeck 目录时只出现一次', () => {
    const home = tempDir('roots-claude-list-')
    const crewdeckClaudeHome = path.join(home, 'Library', 'Application Support', 'Crewdeck', '模型接入', 'claude-home')
    const dirs = claudeProjectsDirs({
      homeDir: home,
      env: { CLAUDE_CONFIG_DIR: crewdeckClaudeHome },
      platform: 'darwin',
    })
    expect(dirs).toEqual([path.join(crewdeckClaudeHome, 'projects')])
  })
})

describe('Windows 路径由 APPDATA 推导', () => {
  it('dsh 与 Claude 都能从 %APPDATA%\\Crewdeck 读到会话日志', async () => {
    const home = tempDir('roots-win-home-')
    const appData = tempDir('roots-win-appdata-')
    const timeMs = Date.parse('2026-12-17T10:00:00+08:00')

    const winDshRoot = path.join(appData, 'Crewdeck', 'dsh', 'home', 'sessions')
    const winClaudeRoot = path.join(appData, 'Crewdeck', '模型接入', 'claude-home', 'projects')
    writeDshLog(winDshRoot, { folder: 'session-win', id: 'win', input: 50, timeMs })
    writeClaudeLog(winClaudeRoot, { entries: [{ timestamp: '2026-12-17T02:00:00.000Z', id: 'msg-win', input: 7 }] })

    const env = { APPDATA: appData }
    expect(dshSessionsDirs({ homeDir: home, env, platform: 'win32' })).toEqual([
      path.join(home, '.dsh', 'sessions'),
      winDshRoot,
    ])
    expect(claudeProjectsDirs({ homeDir: home, env, platform: 'win32' })).toEqual([
      path.join(home, '.claude', 'projects'),
      winClaudeRoot,
    ])

    const dshRecords = await scanDshLogsInProcess(DAY_START, DAY_END, {
      homeDir: home,
      env,
      platform: 'win32',
    })
    expect(sumInput(dshRecords)).toBe(50)

    const claudeRecords = await scanClaudeLogs(DAY_START, DAY_END, {
      homeDir: home,
      env,
      platform: 'win32',
    })
    expect(sumInput(claudeRecords)).toBe(7)
  })
})