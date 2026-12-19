/* @vitest-environment node */
/**
 * ZCode 用量扫描器测试
 *
 * 全部在 os.tmpdir() 下用 node:sqlite 现建假库，不读本机真库。
 * 覆盖：库不存在、时间窗口边界、只取 completed、口径换算、表不存在、
 * strictScan 损坏库、最早北京日期、Windows 路径与 env 覆盖、
 * withReadOnlyDb 副本回退与临时目录清理、扫描后原库字节不变。
 *
 * @module tests/harness/zcodeScan
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  zcodeRoots,
  zcodeStatus,
  scanZcodeLogs,
  findEarliestZcodeDate,
} = require('../../electron/services/usageLogScan/zcode')
const { withReadOnlyDb } = require('../../electron/services/usageLogScan/sqliteRead')

const START = new Date('2026-01-01T00:00:00.000Z')
const END = new Date('2026-01-02T00:00:00.000Z')

/** 测试依赖：隔离 env，避免读本机环境变量 */
function depsFor(homeDir, extra = {}) {
  return { homeDir, env: {}, pathImpl: path, ...extra }
}

/** 在 home 下建 ZCode 假库，返回库路径 */
function createZcodeDb(homeDir, { table = true, sessionColumn = true, rows = [] } = {}) {
  const dir = path.join(homeDir, '.zcode', 'cli', 'db')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'db.sqlite')
  const db = new DatabaseSync(file)

  if (table) {
    const sessionDef = sessionColumn ? ', session_id TEXT' : ''
    db.exec(`CREATE TABLE model_usage (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      completed_at INTEGER,
      provider_id TEXT,
      model_id TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
      provider_total_tokens INTEGER,
      computed_total_tokens INTEGER NOT NULL DEFAULT 0
      ${sessionDef}
    )`)
  }

  if (table && rows.length > 0) {
    const base = `INSERT INTO model_usage (
      id, status, started_at, completed_at, provider_id, model_id,
      input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens
      ${sessionColumn ? ', session_id' : ''}
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${sessionColumn ? ', ?' : ''})`
    const insert = db.prepare(base)
    for (const row of rows) {
      const values = [
        row.id,
        row.status ?? 'completed',
        row.started_at ?? row.completed_at ?? START.getTime(),
        row.completed_at === undefined ? row.started_at : row.completed_at,
        row.provider_id ?? 'baiduqianfan',
        row.model_id ?? 'deepseek-v4.1-flash-1017',
        row.input_tokens ?? 0,
        row.output_tokens ?? 0,
        row.cache_read_input_tokens ?? 0,
        row.cache_creation_input_tokens ?? 0,
      ]
      if (sessionColumn) values.push(row.session_id ?? 'sess-1')
      insert.run(...values)
    }
  }

  db.close()
  return file
}

describe('ZCode 扫描器', () => {
  it('roots 用 path.win32 拼出 Windows 路径，env 可覆盖', () => {
    expect(
      zcodeRoots({ homeDir: 'C:\\Users\\x', env: {}, pathImpl: path.win32 })
    ).toEqual(['C:\\Users\\x\\.zcode\\cli\\db\\db.sqlite'])
    expect(
      zcodeRoots({
        homeDir: 'C:\\Users\\x',
        env: { ZCODE_STORAGE_DIR: 'D:\\storage' },
        pathImpl: path.win32,
      })
    ).toEqual(['D:\\storage\\cli\\db\\db.sqlite'])
    expect(
      zcodeRoots({
        homeDir: 'C:\\Users\\x',
        env: { ZCODE_STORAGE_DIR: 'D:\\storage\\cli' },
        pathImpl: path.win32,
      })
    ).toEqual(['D:\\storage\\cli\\db\\db.sqlite'])
  })

  it('status 区分 missing / present', async () => {
    const home = tempDir('zcode-status-')
    const deps = depsFor(home)
    await expect(zcodeStatus(deps)).resolves.toBe('missing')
    createZcodeDb(home)
    await expect(zcodeStatus(deps)).resolves.toBe('present')
  })

  it('库不存在时扫描返回 []、最早日期为 null', async () => {
    const home = tempDir('zcode-missing-')
    const deps = depsFor(home)
    await expect(scanZcodeLogs(START, END, deps)).resolves.toEqual([])
    await expect(findEarliestZcodeDate(deps)).resolves.toBeNull()
  })

  it('只取 completed，时间窗口为 [start, end)，completed_at 缺失用 started_at', async () => {
    const home = tempDir('zcode-window-')
    const rows = [
      {
        id: 'at-start',
        status: 'completed',
        started_at: START.getTime(),
        completed_at: START.getTime(),
        provider_id: 'baiduqianfan',
        model_id: 'deepseek-v4.1-flash-1017',
        input_tokens: 1000,
        output_tokens: 100,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 50,
        session_id: 's1',
      },
      {
        id: 'before-start',
        status: 'completed',
        started_at: START.getTime() - 1,
        completed_at: START.getTime() - 1,
      },
      {
        id: 'mid-fallback-start',
        status: 'completed',
        started_at: START.getTime() + 60 * 60 * 1000,
        completed_at: null,
        input_tokens: 100,
        output_tokens: 10,
        cache_read_input_tokens: 80,
        cache_creation_input_tokens: 50,
        session_id: 's2',
      },
      {
        id: 'at-end',
        status: 'completed',
        started_at: END.getTime(),
        completed_at: END.getTime(),
      },
      {
        id: 'running-mid',
        status: 'running',
        started_at: START.getTime() + 1000,
        completed_at: START.getTime() + 1000,
      },
      {
        id: 'error-mid',
        status: 'error',
        started_at: START.getTime() + 2000,
        completed_at: START.getTime() + 2000,
      },
      {
        id: 'cancelled-mid',
        status: 'cancelled',
        started_at: START.getTime() + 3000,
        completed_at: START.getTime() + 3000,
      },
    ]
    const file = createZcodeDb(home, { rows })
    const beforeBytes = fs.readFileSync(file)

    const records = await scanZcodeLogs(START, END, depsFor(home))

    expect(records).toEqual([
      {
        timestamp: START.toISOString(),
        model: 'deepseek-v4.1-flash-1017',
        provider: 'baiduqianfan',
        input: 750,
        output: 100,
        cacheRead: 200,
        cacheCreate: 50,
        sessionId: 's1',
        messageId: 'zcode:at-start',
        project: null,
      },
      {
        timestamp: new Date(START.getTime() + 60 * 60 * 1000).toISOString(),
        model: 'deepseek-v4.1-flash-1017',
        provider: 'baiduqianfan',
        // input_tokens 100 小于 cacheRead+cacheCreate，扣完钳到 0
        input: 0,
        output: 10,
        cacheRead: 80,
        cacheCreate: 50,
        sessionId: 's2',
        messageId: 'zcode:mid-fallback-start',
        project: null,
      },
    ])

    // 扫描后原库字节不变
    expect(fs.readFileSync(file).equals(beforeBytes)).toBe(true)
  })

  it('老库没有 session_id 列时 sessionId 为 null', async () => {
    const home = tempDir('zcode-old-schema-')
    createZcodeDb(home, {
      sessionColumn: false,
      rows: [
        {
          id: 'old-row',
          status: 'completed',
          started_at: START.getTime(),
          completed_at: START.getTime(),
          input_tokens: 10,
          output_tokens: 5,
        },
      ],
    })

    const records = await scanZcodeLogs(START, END, depsFor(home))
    expect(records).toHaveLength(1)
    expect(records[0].sessionId).toBeNull()
    expect(records[0].messageId).toBe('zcode:old-row')
  })

  it('表不存在时返回 []、最早日期为 null', async () => {
    const home = tempDir('zcode-no-table-')
    createZcodeDb(home, { table: false })
    const deps = depsFor(home)
    await expect(scanZcodeLogs(START, END, deps)).resolves.toEqual([])
    await expect(findEarliestZcodeDate(deps)).resolves.toBeNull()
  })

  it('strictScan 下损坏库抛错，非 strict 返回 []，临时副本都被清理', async () => {
    const home = tempDir('zcode-corrupt-')
    const dir = path.join(home, '.zcode', 'cli', 'db')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'db.sqlite')
    fs.writeFileSync(file, Buffer.from('this is definitely not a sqlite database'))
    const tmp = tempDir('zcode-corrupt-tmp-')

    await expect(
      scanZcodeLogs(START, END, depsFor(home, { strictScan: false, tmpDir: tmp }))
    ).resolves.toEqual([])
    expect(fs.readdirSync(tmp)).toEqual([])

    await expect(
      findEarliestZcodeDate(depsFor(home, { strictScan: false, tmpDir: tmp }))
    ).resolves.toBeNull()
    expect(fs.readdirSync(tmp)).toEqual([])

    await expect(
      scanZcodeLogs(START, END, depsFor(home, { strictScan: true, tmpDir: tmp }))
    ).rejects.toThrow()
    expect(fs.readdirSync(tmp)).toEqual([])
  })

  it('findEarliestZcodeDate 返回北京日期（UTC 16:30 跨到北京次日）且只算 completed', async () => {
    const home = tempDir('zcode-earliest-')
    createZcodeDb(home, {
      rows: [
        {
          id: 'earlier-running',
          status: 'running',
          started_at: Date.UTC(2025, 11, 31, 0, 0, 0),
          completed_at: Date.UTC(2025, 11, 31, 0, 0, 0),
        },
        {
          id: 'later-completed',
          status: 'completed',
          started_at: Date.UTC(2026, 0, 2, 1, 0, 0),
          completed_at: Date.UTC(2026, 0, 2, 1, 0, 0),
        },
        {
          id: 'earliest-completed',
          status: 'completed',
          started_at: Date.UTC(2026, 0, 1, 16, 30, 0),
          completed_at: Date.UTC(2026, 0, 1, 16, 30, 0),
        },
      ],
    })

    await expect(findEarliestZcodeDate(depsFor(home))).resolves.toBe('2026-01-02')
  })

  it('withReadOnlyDb 注入打开失败后走副本，临时目录最后被删', () => {
    const sourceDir = tempDir('with-ro-zcode-src-')
    const dbFile = path.join(sourceDir, 'source.sqlite')
    const db = new DatabaseSync(dbFile)
    db.exec('CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (42);')
    db.close()

    const tmp = tempDir('with-ro-zcode-tmp-')
    const calls = []
    const value = withReadOnlyDb(
      dbFile,
      (opened) => opened.prepare('SELECT value FROM probe').get().value,
      {
        tmpDir: tmp,
        openDb: (file) => {
          calls.push(file)
          if (calls.length === 1) {
            const error = new Error('database is locked')
            error.code = 'SQLITE_BUSY'
            throw error
          }
          return new DatabaseSync(file, { readOnly: true })
        },
      }
    )

    expect(value).toBe(42)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toBe(dbFile)
    expect(calls[1]).not.toBe(dbFile)
    expect(calls[1].startsWith(tmp)).toBe(true)
    expect(fs.readdirSync(tmp)).toEqual([])
  })

  it('withReadOnlyDb 对不存在的文件抛 ENOENT 且不复制', () => {
    const tmp = tempDir('with-ro-zcode-missing-')
    const missing = path.join(tmp, 'nope.sqlite')
    let caught = null
    try {
      withReadOnlyDb(missing, () => 1, { tmpDir: tmp })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeTruthy()
    expect(caught.code).toBe('ENOENT')
    expect(fs.readdirSync(tmp)).toEqual([])
  })
})