/* @vitest-environment node */
/**
 * MiniMax Code 用量扫描器测试
 *
 * 全部在 os.tmpdir() 下用 node:sqlite 现建假库，不读本机真库（本机未装 MiniMax Code）。
 * 覆盖：库不存在、时间窗口边界、口径换算、表不存在、strictScan 损坏库、
 * 最早北京日期、Windows 路径与 env 覆盖、withReadOnlyDb 副本回退与临时目录清理、
 * 扫描后原库字节不变。
 *
 * @module tests/harness/minimaxScan
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  minimaxRoots,
  minimaxStatus,
  scanMinimaxLogs,
  findEarliestMinimaxDate,
} = require('../../electron/services/usageLogScan/minimax')
const { withReadOnlyDb } = require('../../electron/services/usageLogScan/sqliteRead')

const START = new Date('2026-01-01T00:00:00.000Z')
const END = new Date('2026-01-02T00:00:00.000Z')

/** 测试依赖：隔离 env，避免读本机环境变量 */
function depsFor(homeDir, extra = {}) {
  return { homeDir, env: {}, pathImpl: path, ...extra }
}

/** 在数据根下建 MiniMax 假库，返回库路径 */
function createMinimaxDb(dataRoot, { table = true, rows = [] } = {}) {
  const dir = path.join(dataRoot, 'v2', 'sqlite')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'runtime-state.sqlite')
  const db = new DatabaseSync(file)

  if (table) {
    db.exec(`CREATE TABLE local_runtime_token_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      framework_type TEXT NOT NULL,
      turn_id TEXT,
      model TEXT,
      ts INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      reasoning_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      cost_usd REAL,
      raw TEXT
    )`)
  }

  if (table && rows.length > 0) {
    const insert = db.prepare(`INSERT INTO local_runtime_token_usage (
      id, session_id, agent_name, framework_type, turn_id, model, ts,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens,
      cache_write_tokens, cost_usd, raw
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const row of rows) {
      insert.run(
        row.id ?? null,
        row.session_id ?? 'sess-1',
        row.agent_name ?? 'mavis',
        row.framework_type ?? 'pi-agent',
        row.turn_id ?? 'turn-1',
        row.model === undefined ? 'MiniMax-M3' : row.model,
        row.ts,
        row.input_tokens ?? 0,
        row.output_tokens ?? 0,
        row.reasoning_tokens ?? 0,
        row.cache_read_tokens ?? 0,
        row.cache_write_tokens ?? 0,
        row.cost_usd ?? null,
        row.raw ?? null
      )
    }
  }

  db.close()
  return file
}

describe('MiniMax Code 扫描器', () => {
  it('roots 用 path.win32 拼出 Windows 路径，env 覆盖生效且优先级正确', () => {
    expect(
      minimaxRoots({ homeDir: 'C:\\Users\\x', env: {}, pathImpl: path.win32 })
    ).toEqual(['C:\\Users\\x\\.minimax\\v2\\sqlite\\runtime-state.sqlite'])
    expect(
      minimaxRoots({
        homeDir: 'C:\\Users\\x',
        env: { MINIMAX_DATA_DIR: 'D:\\data' },
        pathImpl: path.win32,
      })
    ).toEqual(['D:\\data\\v2\\sqlite\\runtime-state.sqlite'])
    expect(
      minimaxRoots({
        homeDir: 'C:\\Users\\x',
        env: { MAVIS_DATA_DIR: 'E:\\mavis' },
        pathImpl: path.win32,
      })
    ).toEqual(['E:\\mavis\\v2\\sqlite\\runtime-state.sqlite'])
    expect(
      minimaxRoots({
        homeDir: 'C:\\Users\\x',
        env: { MINIMAX_DATA_DIR: 'D:\\data', MAVIS_DATA_DIR: 'E:\\mavis' },
        pathImpl: path.win32,
      })
    ).toEqual(['D:\\data\\v2\\sqlite\\runtime-state.sqlite'])
  })

  it('status 区分 missing / present，env 指向的数据根同样生效', async () => {
    const home = tempDir('minimax-status-home-')
    const dataRoot = tempDir('minimax-status-env-')
    const deps = depsFor(home)
    await expect(minimaxStatus(deps)).resolves.toBe('missing')
    createMinimaxDb(path.join(home, '.minimax'))
    await expect(minimaxStatus(deps)).resolves.toBe('present')
    await expect(
      minimaxStatus({ homeDir: home, env: { MINIMAX_DATA_DIR: dataRoot }, pathImpl: path })
    ).resolves.toBe('missing')
    createMinimaxDb(dataRoot)
    await expect(
      minimaxStatus({ homeDir: home, env: { MINIMAX_DATA_DIR: dataRoot }, pathImpl: path })
    ).resolves.toBe('present')
  })

  it('库不存在时扫描返回 []、最早日期为 null', async () => {
    const home = tempDir('minimax-missing-')
    const deps = depsFor(home)
    await expect(scanMinimaxLogs(START, END, deps)).resolves.toEqual([])
    await expect(findEarliestMinimaxDate(deps)).resolves.toBeNull()
  })

  it('时间窗口为 [start, end)，口径 input 不含缓存（不再扣减），model 空回退 MiniMax', async () => {
    const home = tempDir('minimax-window-')
    const rows = [
      {
        id: 1,
        session_id: 'sess-1',
        model: 'MiniMax-M3',
        ts: START.getTime(),
        input_tokens: 1000,
        output_tokens: 20,
        reasoning_tokens: 7,
        cache_read_tokens: 400,
        cache_write_tokens: 50,
      },
      {
        id: 2,
        session_id: 'sess-2',
        model: null,
        ts: START.getTime() - 1,
        input_tokens: 999,
        output_tokens: 9,
      },
      {
        id: 3,
        session_id: 'sess-3',
        model: '',
        ts: START.getTime() + 60 * 60 * 1000,
        // input 小于 cache_read：若错误地再扣缓存会被钳成 0，这里应原样保留 100
        input_tokens: 100,
        output_tokens: 5,
        reasoning_tokens: 3,
        cache_read_tokens: 400,
        cache_write_tokens: 50,
      },
      {
        id: 4,
        session_id: 'sess-4',
        model: 'MiniMax-M3',
        ts: END.getTime(),
        input_tokens: 888,
      },
    ]
    const file = createMinimaxDb(path.join(home, '.minimax'), { rows })
    const beforeBytes = fs.readFileSync(file)

    const records = await scanMinimaxLogs(START, END, depsFor(home))

    expect(records).toEqual([
      {
        timestamp: START.toISOString(),
        model: 'MiniMax-M3',
        provider: 'minimax',
        input: 1000,
        output: 20,
        cacheRead: 400,
        cacheCreate: 50,
        sessionId: 'sess-1',
        messageId: 'minimax:runtime-state.sqlite:1',
        project: null,
      },
      {
        timestamp: new Date(START.getTime() + 60 * 60 * 1000).toISOString(),
        model: 'MiniMax',
        provider: 'minimax',
        input: 100,
        output: 5,
        cacheRead: 400,
        cacheCreate: 50,
        sessionId: 'sess-3',
        messageId: 'minimax:runtime-state.sqlite:3',
        project: null,
      },
    ])

    // 扫描后原库字节不变
    expect(fs.readFileSync(file).equals(beforeBytes)).toBe(true)
  })

  it('env 指向的数据根可以被扫描', async () => {
    const home = tempDir('minimax-env-home-')
    const dataRoot = tempDir('minimax-env-data-')
    createMinimaxDb(dataRoot, {
      rows: [
        {
          id: 1,
          model: 'MiniMax-M3',
          ts: START.getTime(),
          input_tokens: 10,
          output_tokens: 2,
        },
      ],
    })

    const records = await scanMinimaxLogs(
      START,
      END,
      depsFor(home, { env: { MAVIS_DATA_DIR: dataRoot } })
    )
    expect(records).toHaveLength(1)
    expect(records[0].input).toBe(10)
  })

  it('表不存在时返回 []、最早日期为 null', async () => {
    const home = tempDir('minimax-no-table-')
    createMinimaxDb(path.join(home, '.minimax'), { table: false })
    const deps = depsFor(home)
    await expect(scanMinimaxLogs(START, END, deps)).resolves.toEqual([])
    await expect(findEarliestMinimaxDate(deps)).resolves.toBeNull()
  })

  it('strictScan 下损坏库抛错，非 strict 返回 []，临时副本都被清理', async () => {
    const home = tempDir('minimax-corrupt-')
    const dir = path.join(home, '.minimax', 'v2', 'sqlite')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'runtime-state.sqlite')
    fs.writeFileSync(file, Buffer.from('garbage bytes instead of sqlite'))
    const tmp = tempDir('minimax-corrupt-tmp-')

    await expect(
      scanMinimaxLogs(START, END, depsFor(home, { strictScan: false, tmpDir: tmp }))
    ).resolves.toEqual([])
    expect(fs.readdirSync(tmp)).toEqual([])

    await expect(
      findEarliestMinimaxDate(depsFor(home, { strictScan: false, tmpDir: tmp }))
    ).resolves.toBeNull()
    expect(fs.readdirSync(tmp)).toEqual([])

    await expect(
      scanMinimaxLogs(START, END, depsFor(home, { strictScan: true, tmpDir: tmp }))
    ).rejects.toThrow()
    expect(fs.readdirSync(tmp)).toEqual([])
  })

  it('findEarliestMinimaxDate 返回北京日期（UTC 16:30 跨到北京次日）', async () => {
    const home = tempDir('minimax-earliest-')
    createMinimaxDb(path.join(home, '.minimax'), {
      rows: [
        {
          id: 1,
          ts: Date.UTC(2026, 0, 2, 1, 0, 0),
          input_tokens: 1,
          output_tokens: 1,
        },
        {
          id: 2,
          ts: Date.UTC(2026, 0, 1, 16, 30, 0),
          input_tokens: 1,
          output_tokens: 1,
        },
      ],
    })

    await expect(findEarliestMinimaxDate(depsFor(home))).resolves.toBe('2026-01-02')
  })

  it('withReadOnlyDb 注入打开失败后走副本，临时目录最后被删', () => {
    const sourceDir = tempDir('with-ro-minimax-src-')
    const dbFile = path.join(sourceDir, 'source.sqlite')
    const db = new DatabaseSync(dbFile)
    db.exec('CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (7);')
    db.close()

    const tmp = tempDir('with-ro-minimax-tmp-')
    const calls = []
    const value = withReadOnlyDb(
      dbFile,
      (opened) => opened.prepare('SELECT value FROM probe').get().value,
      {
        tmpDir: tmp,
        openDb: (file) => {
          calls.push(file)
          if (calls.length === 1) {
            const error = new Error('unable to open database file')
            error.code = 'SQLITE_CANTOPEN'
            throw error
          }
          return new DatabaseSync(file, { readOnly: true })
        },
      }
    )

    expect(value).toBe(7)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toBe(dbFile)
    expect(calls[1]).not.toBe(dbFile)
    expect(calls[1].startsWith(tmp)).toBe(true)
    expect(fs.readdirSync(tmp)).toEqual([])
  })
})