/** 改版用量页：今天/本月折合口径与本月构成按工具/按模型切换；调价历史按当天生效价。 @module tests/usageCostAndTools */
import React from 'react'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import UsageMonitorPage from '../src/pages/UsageMonitorPage'
import { setPricingOverride } from '../src/store/costCalculator'
import pricing from '../src/config/pricing.json'

const opus = { input: 1e6, output: 1e5, cacheRead: 0, cacheCreate: 0, total: 1.1e6 }
const fixture = () => ({
  month: '2026-09',
  today: '2026-09-16',
  earliestDate: '2026-09-01',
  generatedAt: '2026-09-16T04:00:00.000Z',
  days: {
    '2026-09-16': {
      status: 'ready',
      total: 1.1e6,
      models: { 'claude-opus-5-5': opus },
      sources: { claude: { total: 1.1e6, models: { 'claude-opus-5-5': opus } } },
      failedSources: [],
    },
  },
  total: 1.1e6,
  complete: true,
  failedDays: 0,
})
beforeEach(() => {
  setPricingOverride(pricing)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-16T04:00:00.000Z'))
  window.electronAPI = {
    getStore: vi.fn(async () => false),
    setStore: vi.fn(async () => ({ success: true })),
    deleteStore: vi.fn(async () => ({ success: true })),
    aggregateUsageCalendar: vi.fn(async () => ({ success: true, data: fixture() })),
    onUsageCalendarProgress: vi.fn(() => () => {}),
  }
})
afterEach(() => {
  cleanup()
  setPricingOverride(pricing)
  delete window.electronAPI
  vi.useRealTimers()
})
it('今天卡与本月合计按同一口径写「按官方价约值」，金额统一取设计格式', async () => {
  render(<UsageMonitorPage isActive />)
  await screen.findByTestId('today-total')
  // Claude Opus 5.5：1M × $4 + 0.1M × $20 = $6
  expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $6')
  expect(screen.getByTestId('month-total')).toHaveTextContent('本月 1M · 按官方价约值 $6')
  expect(screen.getByTestId('month-mix')).toHaveTextContent('约值 $6')
})
it('本月构成切到按模型，列出模型名和折合金额', async () => {
  render(<UsageMonitorPage isActive />)
  await screen.findByTestId('today-total')
  const mix = screen.getByTestId('month-mix')
  expect(mix).toHaveTextContent('Claude Code')
  fireEvent.click(screen.getByRole('radio', { name: '按模型' }))
  expect(screen.getByTestId('month-mix')).toHaveTextContent('Claude Opus 5.5')
  expect(screen.getByTitle('Claude Opus 5.5').closest('.uc-mrow')).toHaveTextContent('约值 $6')
})
it('调价前的日子按当时价格算（和订阅页同一口径，Astra 1-9）', async () => {
  const { calculateCosts } = await import('../src/store/costCalculator')
  setPricingOverride({ models: { 'demo-model': { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, history: [{ until: '2026-08-01', input: 5, output: 0, cacheRead: 0, cacheWrite: 0 }] } } })
  const models = [{ name: 'demo-model', input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }]
  expect(calculateCosts(models, '2026-07-15').totalCost).toBeCloseTo(5)
  expect(calculateCosts(models, '2026-09-15').totalCost).toBeCloseTo(1)
})