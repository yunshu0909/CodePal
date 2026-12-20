/** D4 history/presentation pure helpers and unassigned reason copy. @module tests/planHistoryUi */
import { it, expect } from 'vitest'
import { failedReasonText, formatRange, cycleMonthLabel, reasonText, isAmbiguousReason, channelLabel } from '../../src/pages/plan/planPresentation'

it('P-01 history range, month label and estimated suffix', () => {
  const cycle = { start: '2026-06-13', end: '2026-07-13', estimated: true }
  expect(formatRange(cycle.start, cycle.end)).toBe('06.13–07.13')
  expect(cycleMonthLabel(cycle, false)).toBe('6月·估')
  expect(cycleMonthLabel({ start: '2026-12-13', estimated: false }, true)).toBe('本期')
})
it('P-05 failure reason per code', () => {
  expect(failedReasonText({ code: 'EACCES', path: '~/.codex/sessions' })).toBe('没有权限读 ~/.codex/sessions')
  expect(failedReasonText({ code: 'EPERM', path: '~/.claude/projects' })).toBe('没有权限读 ~/.claude/projects')
  expect(failedReasonText({ code: 'EIO', path: '~/.codex/sessions' })).toBe('读取出错（EIO）')
  expect(failedReasonText({})).toBe('读取出错（UNKNOWN）')
})
it('P-08 reason copy and orange tone for ambiguous reasons', () => {
  expect(reasonText({ reason: 'no-plan' })).toBe('本机没有对应的订阅')
  expect(reasonText({ reason: 'explicit-only' })).toBe('记录里分不清是订阅还是按量（CodePal 后台调用）')
  expect(reasonText({ reason: 'needs-provider', source: 'dsh' })).toBe('记录里分不清走 DeepSeek Harness 官方还是千帆（旧记录没写供应商）')
  expect(reasonText({ reason: 'tie' })).toBe('两份订阅都对得上，分不清算哪份')
  expect(reasonText({ reason: 'payg' })).toBe('你选了按量付费')
  for (const reason of ['explicit-only', 'needs-provider', 'tie']) expect(isAmbiguousReason({ reason })).toBe(true)
  for (const reason of ['no-plan', 'payg']) expect(isAmbiguousReason({ reason })).toBe(false)
  expect(channelLabel({ source: 'agy', provider: 'google' })).toBe('Antigravity · Google')
  expect(channelLabel({ source: 'dsh', provider: 'deepseek' })).toBe('DeepSeek Harness · DeepSeek')
})
