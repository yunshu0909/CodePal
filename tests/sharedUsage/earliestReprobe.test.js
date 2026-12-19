/* @vitest-environment node */
/** 升级后按有效目录（CODEX_HOME）重探主来源最早日（Astra 1-4）。 @module tests/sharedUsage/earliestReprobe */
import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { tempDir } from '../helpers/tempDir.js'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics } = require('../../electron/services/sharedUsageStatistics')

it('旧元数据记着 11 月 1 日，自定义 CODEX_HOME 里有 8 月 2 日的记录：升级后日历从 8 月 2 日起', async () => {
  const home = tempDir('reprobe-')
  const custom = tempDir('reprobe-codex-')
  const dir = path.join(custom, 'sessions', '2026', '08', '02')
  fs.mkdirSync(dir, { recursive: true })
  const lines = [
    { type: 'session_meta', payload: { model_provider: 'openai' } },
    { type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/x/demo' } },
    { type: 'event_msg', timestamp: '2026-08-02T03:00:00.000Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 90, output_tokens: 1, cached_input_tokens: 0, total_tokens: 91 } } } },
  ]
  fs.writeFileSync(path.join(dir, 'rollout-2026-08-02T03-00-00-11111111-2222-3333-4444-555555555555.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  // 升级前留下的元数据：已探测过、最早日 11 月 1 日、没有 sourcesVersion
  const stats = path.join(home, '.ai-workbench', 'source-daily-stats')
  fs.mkdirSync(stats, { recursive: true })
  const { SCHEMA, SEMANTICS } = require('../../electron/services/sharedUsageStatistics')
  fs.writeFileSync(path.join(stats, 'metadata.json'), JSON.stringify({ schemaVersion: SCHEMA, semantics: SEMANTICS, revision: 1, discovered: true, earliestDate: '2026-11-01', backgroundVersion: 1, openDays: [] }))
  const agy = { status: async () => 'missing', scan: async () => [], earliest: async () => null }
  const s = createSharedUsageStatistics({ homeDir: home, env: { CODEX_HOME: custom }, extraSources: { agy }, nowFn: () => new Date('2026-12-19T04:00:00Z') })
  expect(await s.getEarliestDate()).toBe('2026-08-02')
})
