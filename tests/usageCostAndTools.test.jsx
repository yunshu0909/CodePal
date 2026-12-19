/** 3.0.0 用量页：月头折合费用只出现一次（设了目标也一样，Helium 1-1）；日详情可切「按工具」。 @module tests/usageCostAndTools */
import React from 'react'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import UsageMonitorPage from '../src/pages/UsageMonitorPage'
const opus = { input: 1e6, output: 1e5, cacheRead: 0, cacheCreate: 0, total: 1.1e6 }
const fixture = () => ({ month: '2026-09', today: '2026-09-16', earliestDate: '2026-09-01', days: { '2026-09-16': { status: 'ready', total: 1.1e6, models: { 'claude-opus-5-5': opus }, sources: { claude: 0.8e6, agy: 0.3e6 } } }, total: 1.1e6, complete: true, failedDays: 0 })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-16T12:00:00'))
  window.electronAPI = { getStore: vi.fn(async (key) => (key === 'usageGoal' ? { value: 300, unit: 'M' } : false)), setStore: vi.fn(async () => ({ success: true })), deleteStore: vi.fn(async () => ({ success: true })), aggregateUsageCalendar: vi.fn(async () => ({ success: true, data: fixture() })), onUsageCalendarProgress: vi.fn(() => () => {}) }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete window.electronAPI
})
it('设了日目标时，月头的「折合」只出现一次；日详情显示当天折合', async () => {
  render(<UsageMonitorPage isActive />)
  await screen.findByRole('button', { name: '2026-09-16' })
  // Claude Opus 5.5：1M × $4 + 0.1M × $20 = $6.00
  await screen.findAllByText('$6.00')
  expect(screen.getAllByText(/，折合/)).toHaveLength(1)
  expect(screen.getByTestId('day-detail')).toHaveTextContent('折合 $6.00')
})
it('日详情切到「按工具」按工具列出', async () => {
  render(<UsageMonitorPage isActive />)
  await screen.findByRole('button', { name: '2026-09-16' })
  fireEvent.click(screen.getByRole('radio', { name: '按工具' }))
  const detail = screen.getByTestId('day-detail')
  expect(detail).toHaveTextContent('Claude Code')
  expect(detail).toHaveTextContent('agy')
})

it('调价前的日子按当时价格算（和订阅页同一口径，Astra 1-9）', async () => {
  const { calculateCosts } = await import('../src/store/costCalculator')
  const { setPricingOverride } = await import('../src/store/costCalculator')
  setPricingOverride({ models: { 'demo-model': { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, history: [{ until: '2026-08-01', input: 5, output: 0, cacheRead: 0, cacheWrite: 0 }] } } })
  const models = [{ name: 'demo-model', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }]
  expect(calculateCosts(models, '2026-07-15').totalCost).toBeCloseTo(5)
  expect(calculateCosts(models, '2026-09-15').totalCost).toBeCloseTo(1)
})
