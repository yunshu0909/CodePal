/* @vitest-environment node */
/**
 * 共享用量统计接入扫描子进程（P2 加载提速）
 *
 * 目的：注入子进程式执行器后，扫描结果与同进程扫描逐条一致；
 * 执行器失败时只有该来源该天记 failed（带稳定错误码），其他来源不受影响，
 * 且绝不把失败记成空数组 / 0。
 *
 * @module tests/sharedUsage/scanWorkerIntegration
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  createSharedUsageStatistics,
  setUsageScanIsolatedRunner,
} = require('../../electron/services/sharedUsageStatistics')
const {
  createUsageScanWorkerRunner,
} = require('../../electron/services/usageScanWorkerClient')
const { handleUsageScanRequest } = require('../../electron/services/usageScanWorker')

const NOW = new Date('2026-09-18T04:00:00Z')

afterEach(() => {
  setUsageScanIsolatedRunner(null)
})

function makeStorage(entries) {
  return {
    read: vi.fn(async (key) => structuredClone(entries.get(key) || null)),
    write: vi.fn(async (key, value) => entries.set(key, structuredClone(value))),
    list: vi.fn(async () =>
      [...entries.keys()].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
    ),
  }
}

function makeFakeChild() {
  const handlers = new Map()
  const child = {
    on: (event, callback) => {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(callback)
    },
    emit: (event, payload) => (handlers.get(event) || []).forEach((callback) => callback(payload)),
    postMessage: vi.fn(),
    kill: vi.fn(),
  }
  return child
}

/** 用真实的 worker 请求处理函数撑起假 utilityProcess，覆盖协议 + 窗口上下文复用 */
function makeWorkerFork() {
  const children = []
  const forkFn = vi.fn(() => {
    const child = makeFakeChild()
    let dead = false
    child.kill = vi.fn(() => {
      dead = true
      child.emit('exit', null)
    })
    child.postMessage.mockImplementation((message) => {
      if (message?.type === 'releaseWindow') {
        handler(message)
        return
      }
      if (dead) return
      Promise.resolve(handler(message)).then(
        (response) => {
          if (!dead) child.emit('message', response)
        },
        () => child.emit('exit', 1)
      )
    })
    children.push(child)
    return child
  })
  const handler = handleUsageScanRequest
  return { forkFn, children }
}

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

function claudeRow(id, input, timestamp, model = 'claude-opus-5') {
  return {
    type: 'assistant',
    timestamp,
    cwd: '/tmp/demo',
    message: {
      id,
      model,
      usage: {
        input_tokens: input,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
      },
    },
  }
}

function createHome({ claude = true, codex = true, agy = true, background = true } = {}) {
  const homeDir = tempDir('scan-worker-home-')
  if (claude) {
    writeJsonl(path.join(homeDir, '.claude', 'projects', '-demo', 's.jsonl'), [
      claudeRow('c16a', 10, '2026-09-16T03:00:00Z'),
      claudeRow('c16b', 11, '2026-09-16T04:00:00Z'),
      claudeRow('c17', 20, '2026-09-17T03:00:00Z'),
      claudeRow('c18', 30, '2026-09-18T03:00:00Z'),
    ])
  }
  if (codex) {
    writeJsonl(
      path.join(
        homeDir,
        '.codex',
        'sessions',
        '2026',
        '09',
        '18',
        'rollout-2026-09-18T00-00-00-11111111-2222-3333-4444-555555555555.jsonl'
      ),
      [
        { type: 'session_meta', payload: { model_provider: 'openai' } },
        { type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/tmp/demo' } },
        ...[
          ['2026-09-16T03:30:00Z', 1000, 100],
          ['2026-09-17T03:30:00Z', 2000, 200],
          ['2026-09-18T03:30:00Z', 3000, 300],
        ].map(([timestamp, input, cached]) => ({
          type: 'event_msg',
          timestamp,
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: input,
                output_tokens: 50,
                cached_input_tokens: cached,
                total_tokens: input + 50,
              },
            },
          },
        })),
      ]
    )
  }
  if (agy) {
    const agyDir = path.join(
      homeDir,
      '.gemini',
      'antigravity-cli',
      'brain',
      'conv-demo',
      '.system_generated',
      'logs'
    )
    writeJsonl(path.join(agyDir, 'transcript_full.jsonl'), [
      {
        type: 'model',
        source: 'model',
        status: 'done',
        step_index: 1,
        created_at: '2026-09-16T03:10:00Z',
        model: 'gemini-helium-high',
        input_tokens: 100,
        output_tokens: 5,
        cache_read_tokens: 10,
      },
      {
        type: 'model',
        source: 'model',
        status: 'done',
        step_index: 2,
        created_at: '2026-09-17T03:10:00Z',
        model: 'gemini-helium-high',
        input_tokens: 200,
        output_tokens: 6,
        cache_read_tokens: 20,
      },
    ])
  }
  if (background) {
    writeJsonl(
      path.join(
        homeDir,
        'Library',
        'Application Support',
        'CodePal',
        'models',
        'claude-home',
        'projects',
        '-demo',
        'bg.jsonl'
      ),
      [claudeRow('bg16', 50, '2026-09-16T05:00:00Z', 'glm-5.3')]
    )
  }
  return homeDir
}

function createService({ homeDir, entries = new Map(), scanExecutor } = {}) {
  const storage = makeStorage(entries)
  const service = createSharedUsageStatistics({
    homeDir,
    env: {},
    storage,
    earliestFn: async () => '2026-09-16',
    legacyReadFn: async () => null,
    nowFn: () => new Date(NOW.getTime()),
    ...(scanExecutor === undefined ? {} : { scanExecutor }),
  })
  return { service, entries }
}

describe('sharedUsageStatistics 注入子进程式执行器', () => {
  it('扫描结果与同进程扫描逐条一致；同一次 fillRange 的请求共用同一个窗口 key', async () => {
    const homeDir = createHome()

    const inProcessEntries = new Map()
    const inProcess = createService({ homeDir, entries: inProcessEntries })
    await inProcess.service.ensureRange('2026-09-16', '2026-09-19')

    const fake = makeWorkerFork()
    const runner = createUsageScanWorkerRunner({
      forkFn: fake.forkFn,
      logger: { warn: vi.fn() },
    })
    const requests = []
    const isolatedEntries = new Map()
    const isolated = createService({
      homeDir,
      entries: isolatedEntries,
      scanExecutor: async (request) => {
        requests.push(request)
        return runner(request)
      },
    })
    await isolated.service.ensureRange('2026-09-16', '2026-09-19')

    for (const key of ['2026-09-16', '2026-09-17', '2026-09-18']) {
      expect(inProcessEntries.get(key), key).toBeTruthy()
      expect(isolatedEntries.get(key).sources, key).toEqual(
        inProcessEntries.get(key).sources
      )
    }
    const sources = requests.map((request) => request.source)
    expect(sources).toEqual(expect.arrayContaining(['claude', 'codex', 'agy', 'codepal']))
    expect(new Set(requests.map((request) => request.windowKey)).size).toBe(1)
    expect(new Set(requests.map((request) => request.windowStart.toISOString())).size).toBe(1)
    expect(fake.forkFn).toHaveBeenCalledTimes(1)

    // 下一次 fillRange 是新的窗口 key
    await isolated.service.ensureRange('2026-09-17', '2026-09-18', { force: true })
    const later = requests.at(-1)
    expect(later.windowKey).not.toBe(requests[0].windowKey)
  })

  it('执行器失败只让该来源该天 failed（带稳定错误码），其他来源照常 ready', async () => {
    const homeDir = createHome()
    const fake = makeWorkerFork()
    const runner = createUsageScanWorkerRunner({
      forkFn: fake.forkFn,
      logger: { warn: vi.fn() },
    })
    const entries = new Map()
    const { service } = createService({
      homeDir,
      entries,
      scanExecutor: async (request) => {
        if (request.source === 'claude') {
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
        }
        return runner(request)
      },
    })

    const calendar = await service.getCalendar({ month: '2026-09' })
    const day = calendar.days['2026-09-16']
    expect(day.status).toBe('ready')
    expect(day.failedSources).toEqual([{ id: 'claude', code: 'EACCES', path: '~/.claude/projects' }])
    expect(day.sources.codex).toBeTruthy()
    expect(day.sources.agy).toBeTruthy()
    expect(day.sources.codepal).toBeTruthy()
    expect(day.models['claude-opus-5']).toBeUndefined()

    const entry = entries.get('2026-09-16')
    expect(entry.sources.claude).toMatchObject({
      status: 'failed',
      reason: 'EACCES',
      records: [],
      complete: false,
    })
    expect(entry.sources.codex.status).toBe('ready')
    expect(entry.sources.codex.records.length).toBeGreaterThan(0)
  })

  it('只剩一个来源且执行器失败：整日记 failed，绝不当成空数组 / 0 的 ready', async () => {
    const homeDir = createHome({ claude: true, codex: false, agy: false, background: false })
    const entries = new Map()
    const { service } = createService({
      homeDir,
      entries,
      scanExecutor: async () => {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      },
    })

    const calendar = await service.getCalendar({ month: '2026-09' })
    expect(calendar.days['2026-09-16']).toMatchObject({
      status: 'failed',
      total: 0,
      models: {},
      sources: {},
      failedSources: [{ id: 'claude', code: 'EACCES', path: '~/.claude/projects' }],
    })
    expect(calendar.failedDays).toBeGreaterThan(0)
    expect(calendar.complete).toBe(false)
    expect(entries.get('2026-09-16').sources.claude.status).toBe('failed')
  })

  it('子进程超时记 failed（USAGE_SCAN_WORKER_TIMEOUT）并自动重启：后面的日子照常扫出数据', async () => {
    const homeDir = createHome({ claude: true, codex: false, agy: false, background: false })
    const firstChild = makeFakeChild() // 永不回消息
    const fake = makeWorkerFork()
    let forks = 0
    const forkFn = vi.fn(() => {
      if (forks === 0) {
        forks += 1
        return firstChild
      }
      return fake.forkFn()
    })
    let nextTimerId = 0
    const timers = new Map()
    let markFirstTimer
    const firstTimerScheduled = new Promise((resolve) => { markFirstTimer = resolve })
    const setTimeoutFn = vi.fn((fn, ms) => {
      nextTimerId += 1
      timers.set(nextTimerId, { fn, ms })
      if (nextTimerId === 1) markFirstTimer({ id: nextTimerId, fn, ms })
      return nextTimerId
    })
    const clearTimeoutFn = vi.fn((id) => { timers.delete(id) })
    const runner = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 10,
      logger: { warn: vi.fn() },
      setTimeoutFn,
      clearTimeoutFn,
    })
    const entries = new Map()
    const { service } = createService({ homeDir, entries, scanExecutor: runner })

    const range = service.ensureRange('2026-09-16', '2026-09-19')
    const firstTimer = await firstTimerScheduled
    expect(firstTimer.ms).toBe(10)
    timers.delete(firstTimer.id)
    firstTimer.fn()
    await range

    expect(entries.get('2026-09-16').sources.claude).toMatchObject({
      status: 'failed',
      reason: 'USAGE_SCAN_WORKER_TIMEOUT',
      records: [],
    })
    expect(entries.get('2026-09-17').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-18').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-18').sources.claude.records.length).toBeGreaterThan(0)
    expect(forkFn.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(timers.size).toBe(0)
  })


  it('退出态（dispose）打断在途 fillDay：不再 fork，不把来源写成 failed，旧缓存保留', async () => {
    const homeDir = createHome({ claude: true, codex: true, agy: false, background: false })
    const entries = new Map()
    const seeded = createService({ homeDir, entries })
    await seeded.service.ensureRange('2026-09-16', '2026-09-17')
    const before = JSON.stringify(entries.get('2026-09-16'))
    expect(entries.get('2026-09-16').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-16').sources.codex.status).toBe('ready')

    const firstChild = makeFakeChild()
    let markFirstStarted
    const firstStarted = new Promise((resolve) => { markFirstStarted = resolve })
    firstChild.postMessage.mockImplementation(() => { markFirstStarted() })
    const fake = makeWorkerFork()
    let forks = 0
    const forkFn = vi.fn(() => {
      forks += 1
      if (forks === 1) return firstChild
      return fake.forkFn()
    })
    const timers = new Map()
    let nextTimerId = 0
    const runner = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 120000,
      setTimeoutFn: (fn, ms) => {
        nextTimerId += 1
        timers.set(nextTimerId, { fn, ms })
        return nextTimerId
      },
      clearTimeoutFn: (id) => { timers.delete(id) },
      logger: { warn: vi.fn() },
    })
    const { service } = createService({ homeDir, entries, scanExecutor: runner })

    const range = service.ensureRange('2026-09-16', '2026-09-18', { force: true })
    await firstStarted
    await runner.dispose()
    await expect(range).resolves.toEqual(['2026-09-16', '2026-09-17'])

    expect(forks).toBe(1)
    expect(timers.size).toBe(0)
    expect(JSON.stringify(entries.get('2026-09-16'))).toBe(before)
    expect(entries.get('2026-09-16').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-16').sources.codex.status).toBe('ready')
    expect(entries.get('2026-09-17')).toBeUndefined()
  })
  it('子进程扫到一半没了：马上换个新的重算那天，存下的是完整的，后面接着扫', async () => {
    const homeDir = createHome({ claude: true, codex: false, agy: false, background: false })
    const crashed = makeFakeChild()
    crashed.postMessage.mockImplementation(() => crashed.emit('exit', 1))
    const fake = makeWorkerFork()
    let forks = 0
    const forkFn = vi.fn(() => {
      if (forks === 0) {
        forks += 1
        return crashed
      }
      return fake.forkFn()
    })
    const runner = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 1000,
      logger: { warn: vi.fn() },
    })
    const entries = new Map()
    const { service } = createService({ homeDir, entries, scanExecutor: runner })

    await service.ensureRange('2026-09-16', '2026-09-19')

    const clean = createService({ homeDir, entries: new Map() })
    await clean.service.ensureRange('2026-09-16', '2026-09-19')
    expect(entries.get('2026-09-16').sources.claude).toEqual((await clean.entries.get('2026-09-16')).sources.claude)
    expect(entries.get('2026-09-16').sources.claude.records.length).toBeGreaterThan(0)
    expect(entries.get('2026-09-17').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-18').sources.claude.records.length).toBeGreaterThan(0)
    expect(forkFn.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('非 Electron / 未注入执行器时默认仍走同进程扫描', async () => {
    const homeDir = createHome({ claude: true, codex: false, agy: false, background: false })
    const entries = new Map()
    const { service } = createService({ homeDir, entries })
    await service.ensureRange('2026-09-16', '2026-09-19')
    expect(entries.get('2026-09-16').sources.claude.status).toBe('ready')
    expect(entries.get('2026-09-16').sources.claude.records.length).toBeGreaterThan(0)
  })
})
it('agy 20 万步 transcript：来源不再 failed，按天缓存条数与内容正确', async () => {
  const homeDir = tempDir('agy-large-home-')
  const count = 200000
  const logDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', 'conv-large', '.system_generated', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const lines = new Array(count)
  for (let i = 0; i < count; i += 1) {
    lines[i] = `{"created_at":"2026-09-17T08:00:00.000Z","model":"gemini-helium-high","input_tokens":1,"output_tokens":1,"cache_read_tokens":1,"step_index":${i + 1}}`
  }
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), lines.join('\n') + '\n')

  const entries = new Map()
  const { service } = createService({ homeDir, entries })
  await service.ensureRange('2026-09-17', '2026-09-18')
  const source = entries.get('2026-09-17')?.sources?.agy
  expect(source?.status).toBe('ready')
  expect(source?.reason).toBeUndefined()
  expect(source?.records).toHaveLength(count)
  expect(source.records[0]).toMatchObject({ provider: 'google', input: 1, output: 1 })
  expect(source.records[count - 1]).toMatchObject({ provider: 'google', input: 1, output: 1, timestamp: '2026-09-17T08:00:00.000Z' })
}, 30000)
