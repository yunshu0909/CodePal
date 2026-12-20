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