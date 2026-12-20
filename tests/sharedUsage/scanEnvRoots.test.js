/* @vitest-environment node */
/**
 * 子进程扫描环境变量白名单：新增 DSH_HOME，其它密钥/无关变量仍不跨进程。
 * @module tests/sharedUsage/scanEnvRoots
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { SCAN_ENV_KEYS, pickScanEnv } = require('../../electron/services/usageSourceScan')
const { pickWorkerProcessEnv, createWorkerForkOptions } = require('../../electron/services/usageScanWorkerClient')

describe('扫描子进程路径变量白名单', () => {
  it('DSH_HOME 进入跨进程白名单，API 密钥和其它变量不进入', () => {
    expect(SCAN_ENV_KEYS).toContain('DSH_HOME')

    const env = {
      PATH: '/usr/bin',
      HOME: '/home/u',
      APPDATA: '/appdata',
      CLAUDE_CONFIG_DIR: '/cfg/claude',
      DSH_HOME: '/cfg/dsh',
      DEEPSEEK_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-other',
      CODEPAL_REVIEW_CANARY_KEY: 'canary-value-not-real',
      NODE_OPTIONS: '--inspect',
    }

    expect(pickScanEnv(env)).toEqual({
      CLAUDE_CONFIG_DIR: '/cfg/claude',
      DSH_HOME: '/cfg/dsh',
    })

    const forkEnv = createWorkerForkOptions(env).env
    expect(forkEnv).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/home/u',
      APPDATA: '/appdata',
      CLAUDE_CONFIG_DIR: '/cfg/claude',
      DSH_HOME: '/cfg/dsh',
    })
    expect(forkEnv).not.toHaveProperty('DEEPSEEK_API_KEY')
    expect(forkEnv).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(forkEnv).not.toHaveProperty('CODEPAL_REVIEW_CANARY_KEY')
    expect(forkEnv).not.toHaveProperty('NODE_OPTIONS')
    expect(JSON.stringify(forkEnv)).not.toContain('sk-secret')
    expect(JSON.stringify(forkEnv)).not.toContain('canary-value-not-real')
  })
})
import fs from 'node:fs'
import path from 'node:path'
import { tempDir } from '../helpers/tempDir.js'

it('Windows 自定义 APPDATA：扫描子进程从自身环境兜底 APPDATA 并读到 Crewdeck Claude 目录', async () => {
  const home = tempDir('worker-win-home-')
  const appData = tempDir('worker-win-appdata-')
  const projects = path.join(appData, 'Crewdeck', '模型接入', 'claude-home', 'projects', '-Users-u-proj')
  fs.mkdirSync(projects, { recursive: true })
  fs.writeFileSync(
    path.join(projects, 'session.jsonl'),
    JSON.stringify({
      timestamp: '2026-12-17T02:00:00.000Z',
      cwd: '/Users/u/proj-a',
      message: { id: 'msg-win', model: 'claude-opus-5', usage: { input_tokens: 77, output_tokens: 0 } },
    }) + '\n'
  )
  const previous = process.env.APPDATA
  process.env.APPDATA = appData
  try {
    const { createUsageScanRequestHandler } = require('../../electron/services/usageScanWorker')
    const handler = createUsageScanRequestHandler()
    const response = await handler({
      id: 1,
      source: 'crewdeck-claude',
      start: '2026-12-17T00:00:00.000+08:00',
      end: '2026-12-18T00:00:00.000+08:00',
      homeDir: home,
      env: {},
      platform: 'win32',
      strictScan: true,
      windowKey: 'win-1',
      windowStart: '2026-12-17T00:00:00.000+08:00',
    })
    expect(response.ok).toBe(true)
    expect(response.records.reduce((total, record) => total + record.input, 0)).toBe(77)
  } finally {
    if (previous === undefined) delete process.env.APPDATA
    else process.env.APPDATA = previous
  }
})
