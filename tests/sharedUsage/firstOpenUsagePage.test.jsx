/** 第一次打开用量页：今天算好就先显示，整月在下面接着算，说清算到哪。 @module tests/sharedUsage/firstOpenUsagePage */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import UsageMonitorPage from '../../src/pages/UsageMonitorPage'
import { resetToastForTests } from '../../src/components/Toast'

const tokens = (total) => ({ input: total, output: 0, cacheRead: 0, cacheCreate: 0, total })
const dayOf = (total) => ({
  status: 'ready',
  total,
  models: total ? { 'claude-opus-5-5': tokens(total) } : {},
  sources: total ? { claude: { total, models: { 'claude-opus-5-5': tokens(total) } } } : {},
  failedSources: [],
  generatedAt: '2026-12-20T06:48:00.000Z',
})
/** 12-13 到 12-20，今天 522M、昨天 70M、前面每天少 10M */
const week = () => {
  const days = { '2026-12-20': dayOf(522e6) }
  for (let index = 0; index < 7; index += 1) days[`2026-12-${13 + index}`] = dayOf((index + 1) * 10e6)
  return days
}
const monthData = (days) => ({
  month: '2026-12', today: '2026-12-20', earliestDate: '2026-07-01', generatedAt: '2026-12-20T06:48:00.000Z', days, total: 0, complete: true, failedDays: 0,
})

let answer
let sendProgress
let sendChanged

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T06:48:00.000Z'))
  window.electronAPI = {
    aggregateUsageCalendar: vi.fn(() => new Promise((resolve) => { answer = resolve })),
    onUsageCalendarProgress: (callback) => { sendProgress = callback; return () => {} },
    onUsageStatisticsChanged: (callback) => { sendChanged = callback; return () => {} },
  }
})
afterEach(() => {
  cleanup()
  resetToastForTests()
  delete window.electronAPI
  vi.useRealTimers()
})

const open = () => {
  render(<UsageMonitorPage isActive />)
  return window.electronAPI.aggregateUsageCalendar.mock.calls[0][0].taskId
}
const progress = (event) => act(() => sendProgress(event))

describe('第一次打开用量页', () => {
  it('整月还在算，今天的数先出来；柱子等齐了再画，下面写算到哪；算完换成整月', async () => {
    const taskId = open()
    expect(screen.getByTestId('today-skeleton')).toBeInTheDocument()
    progress({ taskId, processedDays: 8, totalDays: 20, recent: { today: '2026-12-20', days: week() } })
    expect(screen.queryByTestId('today-skeleton')).not.toBeInTheDocument()
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('昨天 70M · 近 7 天日均 40M')
    expect(screen.getByTestId('today-card')).toHaveTextContent('截至 14:48')
    expect(screen.getByTestId('today-rows')).toHaveTextContent('Claude Code')
    const bars = screen.getByTestId('daily-bars')
    expect(bars.querySelectorAll('.uc-bar--future')).toHaveLength(31)
    expect(bars).toHaveTextContent('正在统计 12 月：已算 8 / 20 天')
    expect(screen.queryByTestId('month-mix')).not.toBeInTheDocument()

    await act(async () => answer({ success: true, data: monthData({ ...week(), '2026-12-01': dayOf(100e6) }) }))
    expect(screen.getByTestId('month-total')).toHaveTextContent('本月 902M')
    expect(bars).not.toHaveTextContent('正在统计')
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
  })

  it('昨天和前几天还没算好：写「还在算」，不写成 0', () => {
    const taskId = open()
    const days = week()
    progress({ taskId, processedDays: 1, totalDays: 20, recent: { today: '2026-12-20', days: { '2026-12-20': days['2026-12-20'] } } })
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('昨天、近 7 天日均还在算')
    expect(screen.getByTestId('today-sub')).not.toHaveTextContent('昨天 0')
    progress({ taskId, processedDays: 2, totalDays: 20, recent: { today: '2026-12-20', days: { '2026-12-20': days['2026-12-20'], '2026-12-19': days['2026-12-19'] } } })
    expect(screen.getByTestId('today-sub')).toHaveTextContent('昨天 70M · 近 7 天日均还在算')
  })

  it('刚装上、一条用量都没有：不闪一下 0，直接到空页', async () => {
    const taskId = open()
    progress({ taskId, processedDays: 1, totalDays: 20, recent: { today: '2026-12-20', days: { '2026-12-20': dayOf(0) } } })
    expect(screen.getByTestId('today-skeleton')).toBeInTheDocument()
    await act(async () => answer({ success: true, data: { ...monthData({}), earliestDate: null } }))
    expect(screen.getByTestId('usage-empty')).toBeInTheDocument()
  })

  it('还不知道要算几天时不写「0 / 0 天」；别的请求的进度不理', () => {
    const taskId = open()
    progress({ taskId, processedDays: 0, totalDays: 0, recent: { today: '2026-12-20', days: {} } })
    expect(screen.getByTestId('month-total-skeleton')).toBeInTheDocument()
    progress({ taskId: '别的', processedDays: 3, totalDays: 9, recent: { today: '2026-12-20', days: week() } })
    expect(screen.getByTestId('today-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('daily-bars')).not.toHaveTextContent('正在统计')
  })

  it('后台补往期的通知不重取这个月；真的变了才重取', async () => {
    open()
    await act(async () => answer({ success: true, data: monthData(week()) }))
    const { aggregateUsageCalendar } = window.electronAPI
    expect(aggregateUsageCalendar).toHaveBeenCalledTimes(1)
    act(() => sendChanged({ kind: 'history', revision: 2 }))
    expect(aggregateUsageCalendar).toHaveBeenCalledTimes(1)
    act(() => sendChanged({ revision: 3 }))
    expect(aggregateUsageCalendar).toHaveBeenCalledTimes(2)
  })
})
