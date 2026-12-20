/* @vitest-environment node */
/**
 * 用量扫描子进程客户端（P2 加载提速）
 *
 * 目的：主进程不再同步解析大日志；子进程失败（扫描抛错 / 超时 / 崩溃 / 启动失败）
 * 必须让调用方拿到 reject（由 fillDay 记成对应来源该天 failed），绝不能伪装成空数组；
 * 失败后下一次扫描能自动重启子进程继续扫。
 *
 * @module tests/sharedUsage/scanWorkerClient
 */
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import { tempDir } from '../helpers/tempDir.js'

const require = createRequire(import.meta.url)
const {
  createUsageScanWorkerRunner,
  createWorkerForkOptions,
} = require('../../electron/services/usageScanWorkerClient')
const {
  createUsageScanRequestHandler,
  handleUsageScanRequest,
} = require('../../electron/services/usageScanWorker')

const START = new Date('2026-09-17T00:00:00+08:00')
const END = new Date('2026-09-18T00:00:00+08:00')

/** 最小可用的 utilityProcess 替身 */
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

const request = (overrides = {}) => ({
  source: 'claude',
  start: START,
  end: END,
  homeDir: '/home/u',
  strictScan: true,
  windowKey: 'window-1',
  windowStart: START,
  ...overrides,
})

describe('用量扫描 worker 客户端', () => {
  it('正常返回记录：还原时间戳为 Date，请求带来源/时间/窗口，且不把无关环境变量（密钥）发给子进程', async () => {
    const child = makeFakeChild()
    child.postMessage.mockImplementation((message) => {
      child.emit('message', {
        id: message.id,
        ok: true,
        records: [
          {
            timestamp: '2026-09-17T10:00:00.000+08:00',
            model: 'claude-opus-5',
            input: 1,
            output: 2,
            cacheRead: 3,
            cacheCreate: 0,
            project: 'p',
          },
        ],
      })
    })
    const forkFn = vi.fn(() => child)
    const run = createUsageScanWorkerRunner({ forkFn })

    const records = await run(
      request({ env: { CLAUDE_CONFIG_DIR: '/x', DEEPSEEK_API_KEY: 'sk-should-not-leak' } })
    )

    expect(records).toHaveLength(1)
    expect(records[0].timestamp).toBeInstanceOf(Date)
    expect(records[0].timestamp.getTime()).toBe(Date.parse('2026-09-17T10:00:00.000+08:00'))
    expect(forkFn).toHaveBeenCalledTimes(1)
    const sent = child.postMessage.mock.calls[0][0]
    expect(sent).toMatchObject({
      source: 'claude',
      start: START.toISOString(),
      end: END.toISOString(),
      homeDir: '/home/u',
      strictScan: true,
      windowKey: 'window-1',
      windowStart: START.toISOString(),
      env: { CLAUDE_CONFIG_DIR: '/x' },
    })
    expect(JSON.stringify(sent)).not.toContain('sk-should-not-leak')
  })

  it('子进程扫描抛错：调用方拿到 reject（保留稳定错误码），子进程还活着，下一次请求继续复用', async () => {
    const child = makeFakeChild()
    let first = true
    child.postMessage.mockImplementation((message) => {
      if (first) {
        first = false
        child.emit('message', {
          id: message.id,
          ok: false,
          error: { code: 'EACCES', message: 'permission denied' },
        })
        return
      }
      child.emit('message', {
        id: message.id,
        ok: true,
        records: [{ timestamp: END.toISOString(), model: 'claude-opus-5', input: 5 }],
      })
    })
    const forkFn = vi.fn(() => child)
    const run = createUsageScanWorkerRunner({ forkFn })

    await expect(run(request())).rejects.toMatchObject({ code: 'EACCES' })
    await expect(run(request())).resolves.toHaveLength(1)
    expect(forkFn).toHaveBeenCalledTimes(1)
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('超时：调用方拿到 reject（稳定超时码），杀掉旧子进程；重启后的新子进程不受旧进程 exit 影响', async () => {
    const oldChild = makeFakeChild() // 永不回消息
    const newChild = makeFakeChild()
    const forkFn = vi.fn()
      .mockImplementationOnce(() => oldChild)
      .mockImplementationOnce(() => newChild)
    const logger = { warn: vi.fn() }
    const timers = new Map()
    let nextTimerId = 0
    const setTimeoutFn = vi.fn((fn, ms) => {
      nextTimerId += 1
      timers.set(nextTimerId, { fn, ms })
      return nextTimerId
    })
    const clearTimeoutFn = vi.fn((id) => { timers.delete(id) })
    const run = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 25,
      logger,
      setTimeoutFn,
      clearTimeoutFn,
    })

    const timedOut = run(request())
    expect(setTimeoutFn).toHaveBeenCalledWith(expect.any(Function), 25)
    const [firstTimerId, firstTimer] = [...timers.entries()][0]
    timers.delete(firstTimerId)
    firstTimer.fn()
    await expect(timedOut).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_TIMEOUT' })
    expect(oldChild.kill).toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('timed out'))

    newChild.postMessage.mockImplementation((message) => {
      newChild.emit('message', {
        id: message.id,
        ok: true,
        records: [{ timestamp: END.toISOString(), model: 'claude-opus-5', input: 7 }],
      })
    })
    const second = run(request())
    // 旧进程的 exit 晚到：不能把新进程上正在等的请求一起判死
    oldChild.emit('exit', null)
    await expect(second).resolves.toHaveLength(1)
    expect(forkFn).toHaveBeenCalledTimes(2)
    expect(timers.size).toBe(0)
  })

  it('子进程崩溃退出：进行中的请求 reject（稳定不可用码），下一次请求自动重启子进程并成功', async () => {
    const crashed = makeFakeChild()
    const restarted = makeFakeChild()
    restarted.postMessage.mockImplementation((message) => {
      restarted.emit('message', {
        id: message.id,
        ok: true,
        records: [{ timestamp: END.toISOString(), model: 'claude-opus-5', input: 9 }],
      })
    })
    const forkFn = vi.fn()
      .mockImplementationOnce(() => crashed)
      .mockImplementationOnce(() => restarted)
    const logger = { warn: vi.fn() }
    const run = createUsageScanWorkerRunner({ forkFn, logger })

    const pending = run(request())
    crashed.emit('exit', 1)
    await expect(pending).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE' })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('unavailable'))

    await expect(run(request())).resolves.toHaveLength(1)
    expect(forkFn).toHaveBeenCalledTimes(2)
  })

  it('启动子进程自身抛错：调用方拿到 reject；不卡死，下一次请求能重新启动并成功', async () => {
    const good = makeFakeChild()
    good.postMessage.mockImplementation((message) => {
      good.emit('message', {
        id: message.id,
        ok: true,
        records: [{ timestamp: END.toISOString(), model: 'claude-opus-5', input: 1 }],
      })
    })
    const forkFn = vi.fn()
      .mockImplementationOnce(() => {
        throw new Error('spawn failed')
      })
      .mockImplementation(() => good)
    const logger = { warn: vi.fn() }
    const run = createUsageScanWorkerRunner({ forkFn, logger })

    await expect(run(request())).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE' })
    await expect(run(request())).resolves.toHaveLength(1)
    expect(forkFn).toHaveBeenCalledTimes(2)
  })

  it('释放窗口：没有启动过子进程时不 fork；已启动时发 releaseWindow 消息', async () => {
    const child = makeFakeChild()
    child.postMessage.mockImplementation((message) => {
      child.emit('message', { id: message.id, ok: true, records: [] })
    })
    const forkFn = vi.fn(() => child)
    const run = createUsageScanWorkerRunner({ forkFn })

    run.releaseWindow('never-used')
    expect(forkFn).not.toHaveBeenCalled()

    await run(request())
    run.releaseWindow('window-1')
    expect(child.postMessage).toHaveBeenLastCalledWith({
      type: 'releaseWindow',
      windowKey: 'window-1',
    })
  })

  it('dispose：等待中的请求 reject 并标记 disposed，子进程被杀掉，之后不再 fork', async () => {
    const child = makeFakeChild()
    const forkFn = vi.fn(() => child)
    const run = createUsageScanWorkerRunner({ forkFn, timeoutMs: 1000 })
    const pending = run(request())
    const pendingRejected = expect(pending).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE', disposed: true })
    await run.dispose()
    await pendingRejected
    expect(child.kill).toHaveBeenCalled()
    await expect(run(request())).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE', disposed: true })
    expect(forkFn).toHaveBeenCalledTimes(1)
  })

  it('启动子进程用最小环境白名单：fork 收到的 env 不含白名单外的密钥变量', () => {
    const forkOptions = createWorkerForkOptions({
      PATH: '/usr/bin',
      HOME: '/home/u',
      TMPDIR: '/tmp',
      LANG: 'zh_CN.UTF-8',
      CLAUDE_CONFIG_DIR: '/cfg/claude',
      CODEX_HOME: '/cfg/codex',
      MINIMAX_DATA_DIR: '/cfg/minimax',
      CODEPAL_REVIEW_CANARY_KEY: 'canary-value-not-real',
      ANTHROPIC_API_KEY: 'sk-secret',
      OPENAI_API_KEY: 'sk-other',
      NODE_OPTIONS: '--inspect',
    })
    expect(forkOptions.serviceName).toBe('usage-scan')
    expect(forkOptions.env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/u',
      TMPDIR: '/tmp',
      LANG: 'zh_CN.UTF-8',
      CLAUDE_CONFIG_DIR: '/cfg/claude',
      CODEX_HOME: '/cfg/codex',
      MINIMAX_DATA_DIR: '/cfg/minimax',
    })
    expect(forkOptions.env).not.toHaveProperty('CODEPAL_REVIEW_CANARY_KEY')
    expect(forkOptions.env).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(JSON.stringify(forkOptions.env)).not.toContain('canary-value-not-real')
  })

  it('超时杀掉子进程时，同一子进程上的其他在途请求一并 reject 并清理计时器', async () => {
    const child = makeFakeChild()
    const forkFn = vi.fn(() => child)
    const timers = new Map()
    let nextTimerId = 0
    const setTimeoutFn = vi.fn((fn, ms) => {
      nextTimerId += 1
      timers.set(nextTimerId, { fn, ms })
      return nextTimerId
    })
    const clearTimeoutFn = vi.fn((id) => { timers.delete(id) })
    const run = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 25,
      setTimeoutFn,
      clearTimeoutFn,
      logger: { warn: vi.fn() },
    })

    const first = run(request({ windowKey: 'w1' }))
    const second = run(request({ windowKey: 'w2' }))
    const firstRejected = expect(first).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_TIMEOUT' })
    const secondRejected = expect(second).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE' })
    expect(timers.size).toBe(2)
    const [firstTimerId, firstTimer] = [...timers.entries()][0]
    timers.delete(firstTimerId)
    firstTimer.fn()

    await firstRejected
    await secondRejected
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(timers.size).toBe(0)
  })

  it('发消息异常杀掉旧子进程时，同一子进程上的其他在途请求一并 reject 且日志不泄漏原始路径', async () => {
    const child = makeFakeChild()
    let calls = 0
    child.postMessage.mockImplementation(() => {
      calls += 1
      if (calls === 2) throw new Error('ipc broken at /secret/ipc/path')
    })
    const forkFn = vi.fn(() => child)
    const timers = new Map()
    let nextTimerId = 0
    const setTimeoutFn = vi.fn((fn, ms) => {
      nextTimerId += 1
      timers.set(nextTimerId, { fn, ms })
      return nextTimerId
    })
    const clearTimeoutFn = vi.fn((id) => { timers.delete(id) })
    const logger = { warn: vi.fn() }
    const run = createUsageScanWorkerRunner({
      forkFn,
      timeoutMs: 25,
      setTimeoutFn,
      clearTimeoutFn,
      logger,
    })

    const first = run(request({ windowKey: 'w1' }))
    const firstRejected = expect(first).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE' })
    const second = run(request({ windowKey: 'w2' }))
    const secondRejected = expect(second).rejects.toMatchObject({ code: 'USAGE_SCAN_WORKER_UNAVAILABLE' })
    await firstRejected
    await secondRejected
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(timers.size).toBe(0)
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('/secret/ipc/path')
  })

  it('子进程原始错误写日志前脱敏：只记稳定错误码，不记路径和原文', async () => {
    const child = makeFakeChild()
    const errors = [
      { code: 'EACCES', message: 'EACCES: open /home/u/.claude/secret-project/file.jsonl permission denied' },
      { code: null, message: 'raw /secret/other/file denied' },
    ]
    child.postMessage.mockImplementation((message) => {
      child.emit('message', { id: message.id, ok: false, error: errors.shift() })
    })
    const logger = { warn: vi.fn() }
    const run = createUsageScanWorkerRunner({ forkFn: () => child, logger })

    await expect(run(request())).rejects.toMatchObject({ code: 'EACCES' })
    await expect(run(request())).rejects.toMatchObject({ message: 'raw /secret/other/file denied' })
    const logged = logger.warn.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(logged).toContain('EACCES')
    expect(logged).toContain('UNKNOWN')
    expect(logged).not.toContain('secret-project')
    expect(logged).not.toContain('/secret/other')
    expect(logged).not.toContain('permission denied')
  })
})

describe('用量扫描 worker 入口协议', () => {
  it('在子进程里按窗口 key 创建并复用 windowContext；释放后下次重新创建', async () => {
    const homeDir = tempDir('scan-worker-ctx-')
    const fs = require('node:fs')
    fs.mkdirSync(`${homeDir}/.claude/projects`, { recursive: true })

    const created = []
    const handler = createUsageScanRequestHandler({
      createWindowContextFn: (windowStart) => {
        created.push(windowStart.toISOString())
        return require('../../electron/logScanner').createLogScanWindowContext(windowStart)
      },
    })
    const base = {
      source: 'claude',
      start: START.toISOString(),
      end: END.toISOString(),
      homeDir,
      env: {},
      strictScan: true,
      windowStart: START.toISOString(),
    }

    const first = await handler({ id: 1, ...base, windowKey: 'w1' })
    const second = await handler({ id: 2, ...base, windowKey: 'w1' })
    const third = await handler({ id: 3, ...base, windowKey: 'w2' })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(third.ok).toBe(true)
    expect(created).toEqual([START.toISOString(), START.toISOString()])

    handler({ type: 'releaseWindow', windowKey: 'w1' })
    const fourth = await handler({ id: 4, ...base, windowKey: 'w1' })
    expect(fourth.ok).toBe(true)
    expect(created).toEqual([START.toISOString(), START.toISOString(), START.toISOString()])
  })

  it('扫描报错时回 ok:false 并带上可稳定记录的 code / message，不抛给父进程', async () => {
    const response = await handleUsageScanRequest({
      id: 5,
      source: 'zcode',
      start: START.toISOString(),
      end: END.toISOString(),
      homeDir: '/nonexistent-scan-worker-home',
      env: {},
      strictScan: true,
      windowKey: 'w-error',
      windowStart: START.toISOString(),
    })
    // 没有 zcode 库时是 missing，不应报错
    expect(response).toMatchObject({ id: 5, ok: true, records: [] })

    const bad = await handleUsageScanRequest({
      id: 6,
      source: 'claude',
      start: START.toISOString(),
      end: END.toISOString(),
      homeDir: '/nonexistent-scan-worker-home',
      env: {},
      strictScan: true,
      windowKey: 'w-bad',
      windowStart: START.toISOString(),
      sourceScanFn: undefined,
    })
    // 默认主来源扫描会尝试枚举 ~/.claude/projects，目录不存在会按严格扫描失败返回 ok:false
    expect(bad.id).toBe(6)
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatchObject({ message: expect.any(String) })
    expect(typeof bad.error.code === 'string' || bad.error.code === null).toBe(true)
  })
})