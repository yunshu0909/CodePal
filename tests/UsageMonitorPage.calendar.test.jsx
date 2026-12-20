/** Usage page shell interactions with deterministic daily IPC. @module tests/UsageMonitorPageCalendar */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import UsageMonitorPage from '../src/pages/UsageMonitorPage'
import { setPricingOverride } from '../src/store/costCalculator'
import pricing from '../src/config/pricing.json'

const tokens = (total) => ({ input: total, output: 0, cacheRead: 0, cacheCreate: 0, total })
const day = (total) => {
  const model = tokens(total)
  return { status: 'ready', total, models: { 'claude-opus-5-5': model }, sources: { claude: { total, models: { 'claude-opus-5-5': model } } }, failedSources: [] }
}
const fixture = () => ({
  month: '2026-09',
  today: '2026-09-16',
  earliestDate: '2026-09-01',
  generatedAt: '2026-09-16T04:00:00.000Z',
  days: { '2026-09-15': day(150e6), '2026-09-16': day(120e6) },
  total: 270e6,
  complete: true,
  failedDays: 0,
})
beforeEach(() => {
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
describe('usage monitor page shell', () => {
  it('U-01 显示今天卡，点柱换天不重新请求，未来日子只画占位', async () => {
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('120M'))
    expect(screen.getByTestId('today-card')).toHaveTextContent('今天')
    expect(screen.getByTestId('today-card')).toHaveTextContent('9月16日 周三 · 截至 12:00')
    fireEvent.click(screen.getByRole('button', { name: /^2026-09-15 / }))
    expect(screen.getByTestId('today-card')).toHaveTextContent('9月15日')
    expect(screen.getByTestId('today-total')).toHaveTextContent('150M')
    expect(window.electronAPI.aggregateUsageCalendar).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /^2026-09-17 / })).not.toBeInTheDocument()
    for (const label of ['预估费用', '近30天', '分布分析', '设定目标', '编辑日目标']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })
  it('返回 keep-alive 页面读取已有数据，不重新扫描', async () => {
    const { rerender } = render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('120M'))
    rerender(<UsageMonitorPage isActive={false} />)
    rerender(<UsageMonitorPage isActive />)
    await waitFor(() => expect(window.electronAPI.aggregateUsageCalendar).toHaveBeenCalledTimes(1))
  })
})