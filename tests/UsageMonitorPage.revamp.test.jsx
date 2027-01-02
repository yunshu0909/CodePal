/** U-01～U-07：改版用量监测页（今天卡 / 每天柱 / 本月构成 / 缺价 / 读不出 / 空态 / 长名字）. @module tests/UsageMonitorPage.revamp */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import UsageMonitorPage from '../src/pages/UsageMonitorPage'
import { clampPricePopover } from '../src/pages/usage/usageView'
import { setPricingOverride } from '../src/store/costCalculator'
import { resetToastForTests } from '../src/components/Toast'
import pricing from '../src/config/pricing.json'

const tokens = (total) => ({ input: total, output: 0, cacheRead: 0, cacheCreate: 0, total })
const dayOf = (total, models, sources, extra = {}) => ({
  status: 'ready',
  total,
  models,
  sources,
  failedSources: [],
  ...extra,
})
const claudeDay = (total) => {
  const model = tokens(total)
  return dayOf(total, { 'claude-opus-5-5': model }, { claude: { total, models: { 'claude-opus-5-5': model } } })
}

const basicData = () => {
  const days = {}
  for (let index = 0; index < 7; index += 1) {
    const total = (index + 1) * 10e6
    days[`2026-12-${String(13 + index)}`] = claudeDay(total)
  }
  days['2026-12-20'] = dayOf(
    522e6,
    {
      'claude-opus-5-5': tokens(372e6),
      'gemini-4-hydrogen': tokens(112e6),
      'gpt-6-astra': tokens(38e6),
    },
    {
      claude: { total: 372e6, models: { 'claude-opus-5-5': tokens(372e6) } },
      agy: { total: 112e6, models: { 'gemini-4-hydrogen': tokens(112e6) } },
      codex: { total: 38e6, models: { 'gpt-6-astra': tokens(38e6) } },
    }
  )
  return {
    month: '2026-12',
    today: '2026-12-20',
    earliestDate: '2026-12-13',
    generatedAt: '2026-12-20T06:48:00.000Z',
    days,
    total: 802e6,
    complete: true,
    failedDays: 0,
  }
}

const makeApi = (data, overrides = {}) => ({
  aggregateUsageCalendar: vi.fn(async () => ({ success: true, data })),
  onUsageCalendarProgress: vi.fn(() => () => {}),
  onUsageStatisticsChanged: vi.fn(() => () => {}),
  setPlanLocalPrice: vi.fn(async () => ({ success: true, data: {} })),
  getPricingRegistry: vi.fn(async () => ({ success: true, registry: pricing })),
  getStore: vi.fn(async () => false),
  setStore: vi.fn(async () => true),
  deleteStore: vi.fn(async () => true),
  ...overrides,
})

const install = (data, overrides = {}) => {
  window.electronAPI = makeApi(data, overrides)
  return window.electronAPI
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T06:48:00.000Z'))
})

afterEach(() => {
  cleanup()
  resetToastForTests()
  setPricingOverride(pricing)
  delete window.electronAPI
  vi.useRealTimers()
})

describe('用量监测页改版', () => {
  it('U-01 日常：今天大数、副行、工具条形行、本月合计和图例', async () => {
    install(basicData())
    render(<UsageMonitorPage isActive />)
    await screen.findByText('522M')
    const card = screen.getByTestId('today-card')
    expect(card).toHaveTextContent('今天')
    expect(card).toHaveTextContent('12月20日 周日 · 截至 14:48')
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $2,036 · 昨天 70M · 近 7 天日均 40M')

    const rows = Array.from(screen.getByTestId('today-rows').querySelectorAll('.uc-today-row'))
    expect(rows.map((row) => row.querySelector('.uc-mrow-name').textContent)).toEqual(['Claude Code', 'Antigravity', 'Codex'])
    expect(rows.map((row) => row.querySelector('.uc-mrow-val').textContent)).toEqual(['372M', '112M', '38M'])
    expect(rows[0].getAttribute('style')).toContain('var(--tool-claude)')
    expect(rows[1].getAttribute('style')).toContain('var(--m4)')
    expect(rows[2].getAttribute('style')).toContain('var(--tool-codex)')

    expect(screen.getByTestId('month-total')).toHaveTextContent('本月 802M · 按官方价约值 $3,156')
    expect(screen.getByTestId('month-legend')).toHaveTextContent('Claude Code')
    expect(screen.getByTestId('month-legend')).toHaveTextContent('Codex')
    expect(screen.getByTestId('month-legend')).toHaveTextContent('Antigravity')
  })

  it('动-03.2 本月构成写明从哪天算起，金额写「约值」；翻到上个月写整月的起止', async () => {
    const data = { ...basicData(), earliestDate: '2026-10-01' }
    const api = install(data)
    render(<UsageMonitorPage isActive />)
    await screen.findByText('522M')
    expect(screen.getByTestId('month-mix')).toHaveTextContent('本月构成12.01 起')
    const cost = screen.getByTestId('month-mix').querySelector('.uc-mrow-cost')
    expect(cost.textContent).toMatch(/^约值 \$/)
    api.aggregateUsageCalendar.mockImplementation(async () => ({ success: true, data: { ...data, month: '2026-11', days: { '2026-11-15': data.days['2026-12-15'] } } }))
    fireEvent.click(screen.getByRole('button', { name: '上个月' }))
    await waitFor(() => expect(screen.getByTestId('month-mix')).toHaveTextContent('11.01–11.30'))
  })

  it('U-02 今天还没用：主角 0，副行写今天还没有用量', async () => {
    const data = basicData()
    data.days['2026-12-20'] = dayOf(0, {}, {})
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.queryByTestId('today-skeleton')).not.toBeInTheDocument())
    expect(screen.getByTestId('month-total')).toHaveTextContent('本月 280M')
    expect(screen.getByTestId('today-total')).toHaveTextContent('0')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('今天还没有用量 · 昨天 70M · 近 7 天日均 40M')
    expect(screen.getByTestId('today-rows').querySelectorAll('.uc-today-row')).toHaveLength(0)
    expect(screen.getByTestId('today-card')).not.toHaveTextContent('约值')
  })

  it('U-03 加载中：主角、副行、条形行、本月合计原位骨架', () => {
    install(basicData(), { aggregateUsageCalendar: vi.fn(() => new Promise(() => {})) })
    render(<UsageMonitorPage isActive />)
    expect(screen.getByTestId('today-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('month-total-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('today-card')).toHaveTextContent('今天')
    expect(screen.queryByText('522M')).not.toBeInTheDocument()
    expect(screen.queryByTestId('month-mix')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-bars').querySelectorAll('.uc-bar--future').length).toBeGreaterThan(20)
  })

  it('U-04 有模型缺价：橙色提示、补价格弹层，成功逐模型保存并重算', async () => {
    const data = basicData()
    data.days['2026-12-20'] = dayOf(
      100e6,
      {
        'claude-opus-5-5': tokens(60e6),
        'demo-noprice-one': tokens(25e6),
        'demo-noprice-two': tokens(15e6),
      },
      {
        claude: { total: 60e6, models: { 'claude-opus-5-5': tokens(60e6) } },
        codex: {
          total: 40e6,
          models: { 'demo-noprice-one': tokens(25e6), 'demo-noprice-two': tokens(15e6) },
        },
      }
    )
    const api = install(data)
    api.setPlanLocalPrice = vi.fn(async () => ({ success: true, data: {} }))
    const registry = {
      ...pricing,
      models: {
        ...pricing.models,
        'demo-noprice-one': { displayName: 'Demo NoPrice One', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
        'demo-noprice-two': { displayName: 'Demo NoPrice Two', input: 0.5, output: 1, cacheRead: 0.05, cacheWrite: 0.5 },
      },
    }
    api.getPricingRegistry = vi.fn(async () => ({ success: true, registry }))
    render(<UsageMonitorPage isActive />)
    const warn = await screen.findByTestId('today-missing')
    expect(warn).toHaveTextContent('demo-noprice-one、demo-noprice-two 没有 API 价，折合里没算')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $240')

    fireEvent.click(screen.getByRole('button', { name: '补价格' }))
    expect(screen.getByRole('dialog', { name: '补价格' })).toBeInTheDocument()
    expect(screen.getByText('补模型价格（每 100 万 Token，美元）')).toBeInTheDocument()
    expect(screen.getByText('填官方价；以后价格表更新了会自动换成官方的')).toBeInTheDocument()
    const values = {
      'demo-noprice-one': { '输入': '1', '输出': '2', '缓存读': '0.1', '缓存写': '1.25' },
      'demo-noprice-two': { '输入': '0.5', '输出': '1', '缓存读': '0.05', '缓存写': '0.5' },
    }
    for (const [model, fields] of Object.entries(values)) {
      for (const [label, value] of Object.entries(fields)) {
        fireEvent.change(screen.getByLabelText(`${model} ${label}价`), { target: { value } })
      }
    }
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.setPlanLocalPrice).toHaveBeenCalledTimes(2))
    expect(api.setPlanLocalPrice).toHaveBeenNthCalledWith(1, {
      model: 'demo-noprice-one', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25,
    })
    expect(api.setPlanLocalPrice).toHaveBeenNthCalledWith(2, {
      model: 'demo-noprice-two', input: 0.5, output: 1, cacheRead: 0.05, cacheWrite: 0.5,
    })
    await waitFor(() => expect(api.getPricingRegistry).toHaveBeenCalledTimes(1))
    await screen.findByText('价格已保存')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '补价格' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('today-missing')).not.toBeInTheDocument())
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $273')
  })

  it('U-04 补价格失败：弹层内红字、填的数保留、不保存成功', async () => {
    const data = basicData()
    data.days['2026-12-20'] = dayOf(
      100e6,
      { 'claude-opus-5-5': tokens(90e6), 'demo-noprice-model': tokens(10e6) },
      {
        claude: { total: 90e6, models: { 'claude-opus-5-5': tokens(90e6) } },
        codex: { total: 10e6, models: { 'demo-noprice-model': tokens(10e6) } },
      }
    )
    const api = install(data)
    api.setPlanLocalPrice = vi.fn(async () => ({ success: false, error: 'PLAN_PRICE_SAVE_FAILED' }))
    render(<UsageMonitorPage isActive />)
    await screen.findByTestId('today-missing')
    fireEvent.click(screen.getByRole('button', { name: '补价格' }))
    const input = screen.getByLabelText('demo-noprice-model 输入价')
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('demo-noprice-model 输出价'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('demo-noprice-model 缓存读价'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('demo-noprice-model 缓存写价'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('保存失败，请重试')
    expect(screen.getByRole('dialog', { name: '补价格' })).toBeInTheDocument()
    expect(input).toHaveValue('1')
    expect(api.setPlanLocalPrice).toHaveBeenCalledTimes(1)
    expect(api.getPricingRegistry).not.toHaveBeenCalled()
    expect(screen.queryByText('价格已保存')).not.toBeInTheDocument()
  })

  it('U-05 一个工具读不出：大数不含该工具、灰点 —、原因红字和重试调用', async () => {
    const data = basicData()
    data.days['2026-12-20'] = dayOf(
      484e6,
      { 'claude-opus-5-5': tokens(372e6), 'gemini-4-hydrogen': tokens(112e6) },
      {
        claude: { total: 372e6, models: { 'claude-opus-5-5': tokens(372e6) } },
        agy: { total: 112e6, models: { 'gemini-4-hydrogen': tokens(112e6) } },
      },
      { failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }] }
    )
    const api = install(data)
    render(<UsageMonitorPage isActive />)
    await screen.findByText('484M')
    expect(screen.getByTestId('today-total')).toHaveTextContent('484M')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('不含读不出的 Codex')
    const rows = Array.from(screen.getByTestId('today-rows').querySelectorAll('.uc-today-row'))
    expect(rows.map((row) => row.querySelector('.uc-mrow-name').textContent)).toEqual(['Claude Code', 'Antigravity', 'Codex'])
    expect(rows[2].querySelector('.uc-mrow-val')).toHaveTextContent('—')
    expect(rows[2].getAttribute('style')).toContain('var(--fg-4)')
    expect(screen.getByTestId('day-failed')).toHaveTextContent('Codex 的记录读不出：没有权限读 ~/.codex/sessions')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(api.aggregateUsageCalendar).toHaveBeenCalledTimes(2))
    expect(api.aggregateUsageCalendar.mock.calls.at(-1)[0]).toMatchObject({ month: '2026-12', retryDate: '2026-12-20' })
  })

  it('U-05 其他读取错误写读取出错（code）', async () => {
    const data = basicData()
    data.earliestDate = '2026-12-20'
    data.days = {
      '2026-12-20': dayOf(
        100e6,
        { 'claude-opus-5-5': tokens(100e6) },
        { claude: { total: 100e6, models: { 'claude-opus-5-5': tokens(100e6) } } },
        { failedSources: [{ id: 'dsh', code: 'EIO', path: '~/.dsh/sessions' }] }
      ),
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('100M'))
    expect(screen.getByTestId('day-failed')).toHaveTextContent('DeepSeek Harness 的记录读不出：读取出错（EIO）')
  })

  it('U-06 本机没有记录：整块空态和支持工具清单，不显示另外两张卡', async () => {
    const data = {
      month: '2026-12',
      today: '2026-12-20',
      earliestDate: null,
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {},
      total: 0,
      complete: true,
      failedDays: 0,
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await screen.findByText('本机还没有 AI 编程记录')
    const empty = screen.getByTestId('usage-empty')
    expect(empty).toHaveTextContent(
      'Claude Code、Codex、Antigravity、ZCode、Kimi Code、MiniMax Code、DeepSeek Harness'
    )
    expect(screen.queryByTestId('today-card')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-bars')).not.toBeInTheDocument()
    expect(screen.queryByTestId('month-mix')).not.toBeInTheDocument()
  })

  it('U-07 长名字大数：大数到 B，模型名单行截断带完整 title', async () => {
    const longName = 'Claude Opus 5.5 (1M context, extended thinking preview)'
    const data = {
      month: '2026-12',
      today: '2026-12-20',
      earliestDate: '2026-12-20',
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {
        '2026-12-20': dayOf(
          12.4e9,
          { [longName]: tokens(12.4e9) },
          { claude: { total: 12.4e9, models: { [longName]: tokens(12.4e9) } } }
        ),
      },
      total: 12.4e9,
      complete: true,
      failedDays: 0,
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('12.4B'))
    expect(screen.getByTestId('today-total')).toHaveTextContent('12.4B')
    fireEvent.click(screen.getByRole('radio', { name: '按模型' }))
    const name = screen.getByTitle(longName)
    expect(name).toHaveTextContent(longName)
    expect(name).toHaveClass('uc-mrow-name')
  })

  it('点柱换天：标题换成那天、回到今天、再点同一根柱也回来', async () => {
    const api = install(basicData())
    render(<UsageMonitorPage isActive />)
    await screen.findByText('522M')
    fireEvent.click(screen.getByRole('button', { name: /^2026-12-15 / }))
    expect(screen.getByTestId('today-card')).toHaveTextContent('12月15日')
    expect(screen.getByTestId('today-total')).toHaveTextContent('30M')
    expect(screen.getByRole('button', { name: '回到今天' })).toBeInTheDocument()
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $120 · 前一天 20M')
    expect(api.aggregateUsageCalendar).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '回到今天' }))
    expect(screen.getByTestId('today-card')).toHaveTextContent('今天')
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
    expect(screen.queryByRole('button', { name: '回到今天' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^2026-12-15 / }))
    expect(screen.getByTestId('today-card')).toHaveTextContent('12月15日')
    fireEvent.click(screen.getByRole('button', { name: /^2026-12-15 / }))
    expect(screen.getByTestId('today-card')).toHaveTextContent('今天')
    expect(screen.getByTestId('today-total')).toHaveTextContent('522M')
  })

  it('本月构成按工具/按模型切换；缺价模型单独成行、不折进其他', async () => {
    const data = {
      month: '2026-12',
      today: '2026-12-20',
      earliestDate: '2026-12-20',
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {
        '2026-12-20': dayOf(
          285e6,
          {
            'claude-opus-5-5': tokens(70e6),
            'claude-sonnet-5-5': tokens(60e6),
            'claude-haiku-5-5': tokens(50e6),
            'gpt-6-astra': tokens(40e6),
            'gpt-6-sol': tokens(30e6),
            'gemini-4-hydrogen': tokens(20e6),
            'gpt-6-luna': tokens(10e6),
            'mystery-model': tokens(5e6),
          },
          {
            claude: {
              total: 180e6,
              models: {
                'claude-opus-5-5': tokens(70e6),
                'claude-sonnet-5-5': tokens(60e6),
                'claude-haiku-5-5': tokens(50e6),
              },
            },
            codex: {
              total: 85e6,
              models: {
                'gpt-6-astra': tokens(40e6),
                'gpt-6-sol': tokens(30e6),
                'gpt-6-luna': tokens(10e6),
                'mystery-model': tokens(5e6),
              },
            },
            agy: { total: 20e6, models: { 'gemini-4-hydrogen': tokens(20e6) } },
          }
        ),
      },
      total: 285e6,
      complete: true,
      failedDays: 0,
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('285M'))
    const mix = screen.getByTestId('month-mix')
    const toolRows = Array.from(mix.querySelectorAll('.uc-mrow--mix'))
    const codexRow = toolRows.find((row) => row.querySelector('.uc-mrow-name').textContent === 'Codex')
    expect(codexRow.querySelector('.uc-mrow-cost')).toHaveTextContent('缺价')

    fireEvent.click(screen.getByRole('radio', { name: '按模型' }))
    const modelRows = Array.from(screen.getByTestId('month-mix').querySelectorAll('.uc-mrow--mix'))
    const missingRow = modelRows.find((row) => row.querySelector('.uc-mrow-name').textContent === 'mystery-model')
    expect(missingRow.querySelector('.uc-mrow-cost')).toHaveTextContent('没价格')
    const otherRow = modelRows.find((row) => row.querySelector('.uc-mrow-name').textContent.startsWith('其他'))
    expect(otherRow.querySelector('.uc-mrow-name')).toHaveTextContent('其他 1 个')
  })

  it('定位：补价格弹层按触发按钮夹在卡片内，小箭头跟随按钮中心', () => {
    const left = clampPricePopover({ cardLeft: 200, cardRight: 700, buttonLeft: 220, buttonRight: 270, width: 300 })
    expect(left.left).toBe(200)
    expect(left.width).toBe(300)
    expect(left.arrowLeft).toBeCloseTo(45)
    expect(left.left).toBeGreaterThanOrEqual(200)
    expect(left.left + left.width).toBeLessThanOrEqual(700)

    const right = clampPricePopover({ cardLeft: 200, cardRight: 700, buttonLeft: 660, buttonRight: 700, width: 300 })
    expect(right.left).toBe(400)
    expect(right.left + right.width).toBeLessThanOrEqual(700)
    expect(right.arrowLeft).toBeCloseTo(280)

    const centered = clampPricePopover({ cardLeft: 100, cardRight: 700, buttonLeft: 400, buttonRight: 450, width: 300 })
    expect(centered.left).toBe(156)
    expect(centered.arrowLeft).toBeCloseTo(269)
    expect(centered.left + centered.arrowLeft).toBeCloseTo(425)
  })

  it('U-01 返工：月初 1 号取上月数据算昨天和近 7 天日均', async () => {
    vi.setSystemTime(new Date('2026-12-01T06:00:00.000Z'))
    const dec = {
      month: '2026-12',
      today: '2026-12-01',
      earliestDate: '2026-11-24',
      generatedAt: '2026-12-01T06:00:00.000Z',
      days: { '2026-12-01': claudeDay(50e6) },
      total: 50e6,
      complete: true,
      failedDays: 0,
    }
    const novDays = {}
    for (let day = 24; day <= 30; day += 1) novDays[`2026-11-${day}`] = claudeDay(100e6)
    const nov = {
      month: '2026-11',
      today: '2026-12-01',
      earliestDate: '2026-11-24',
      generatedAt: '2026-11-30T16:00:00.000Z',
      days: novDays,
      total: 700e6,
      complete: true,
      failedDays: 0,
    }
    const api = install(dec)
    api.aggregateUsageCalendar = vi.fn(async ({ month }) => ({ success: true, data: month === '2026-11' ? nov : dec }))
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('50M'))
    await waitFor(() => expect(screen.getByTestId('today-sub')).toHaveTextContent('昨天 100M · 近 7 天日均 100M'))
    expect(api.aggregateUsageCalendar.mock.calls.some(([params]) => params.month === '2026-11')).toBe(true)
  })

  it('U-01 返工：点选 1 号时取上月数据，前一天照常显示', async () => {
    vi.setSystemTime(new Date('2026-12-12T06:00:00.000Z'))
    const dec = {
      month: '2026-12',
      today: '2026-12-12',
      earliestDate: '2026-11-24',
      generatedAt: '2026-12-12T06:00:00.000Z',
      days: { '2026-12-01': claudeDay(50e6), '2026-12-12': claudeDay(10e6) },
      total: 60e6,
      complete: true,
      failedDays: 0,
    }
    const novDays = {}
    for (let day = 24; day <= 30; day += 1) novDays[`2026-11-${day}`] = claudeDay(100e6)
    const nov = {
      month: '2026-11',
      today: '2026-12-12',
      earliestDate: '2026-11-24',
      generatedAt: '2026-11-30T16:00:00.000Z',
      days: novDays,
      total: 700e6,
      complete: true,
      failedDays: 0,
    }
    const api = install(dec)
    api.aggregateUsageCalendar = vi.fn(async ({ month }) => ({ success: true, data: month === '2026-11' ? nov : dec }))
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('10M'))
    fireEvent.click(screen.getByRole('button', { name: /^2026-12-01 / }))
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('50M'))
    await waitFor(() => expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $200 · 前一天 100M'))
    expect(api.aggregateUsageCalendar.mock.calls.some(([params]) => params.month === '2026-11')).toBe(true)
  })

  it('U-05 返工：昨天整天读失败写「昨天 —」，近 7 天不计入失败天', async () => {
    const data = basicData()
    data.days['2026-12-19'] = {
      status: 'failed',
      total: 0,
      models: {},
      sources: {},
      failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }],
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('522M'))
    expect(screen.getByTestId('today-sub')).toHaveTextContent('昨天 —')
    expect(screen.getByTestId('today-sub')).not.toHaveTextContent('昨天 0')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('近 7 天日均 35M')
  })

  it('U-05 返工：当前看的那天整天读失败主角 —，不写今天还没有用量，卡底原因和重试', async () => {
    const data = basicData()
    data.days['2026-12-20'] = {
      status: 'failed',
      total: 0,
      models: {},
      sources: {},
      failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }],
    }
    const api = install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('—'))
    expect(screen.getByTestId('today-sub')).not.toHaveTextContent('今天还没有用量')
    expect(screen.getByTestId('today-sub')).toHaveTextContent('不含读不出的 Codex')
    expect(screen.getByTestId('day-failed')).toHaveTextContent('Codex 的记录读不出：没有权限读 ~/.codex/sessions')
    const rows = Array.from(screen.getByTestId('today-rows').querySelectorAll('.uc-today-row'))
    expect(rows.map((row) => row.querySelector('.uc-mrow-name').textContent)).toEqual(['Codex'])
    expect(rows[0].querySelector('.uc-mrow-val')).toHaveTextContent('—')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(api.aggregateUsageCalendar).toHaveBeenCalledTimes(2))
    expect(api.aggregateUsageCalendar.mock.calls.at(-1)[0]).toMatchObject({ month: '2026-12', retryDate: '2026-12-20' })
  })

  it('U-06 返工：切到没有记录的历史月，第一张卡显示该月没有用量并可回到今天', async () => {
    const data = basicData()
    data.earliestDate = '2026-10-01'
    const novEmpty = {
      month: '2026-11',
      today: '2026-12-20',
      earliestDate: '2026-10-01',
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {},
      total: 0,
      complete: true,
      failedDays: 0,
    }
    const api = install(data)
    api.aggregateUsageCalendar = vi.fn(async ({ month }) => ({ success: true, data: month === '2026-11' ? novEmpty : data }))
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('522M'))
    fireEvent.click(screen.getByRole('button', { name: '上个月' }))
    const empty = await screen.findByTestId('today-month-empty')
    expect(empty).toHaveTextContent('11月没有用量')
    expect(empty).toHaveTextContent('11月')
    expect(screen.queryByTestId('today-card')).not.toBeInTheDocument()
    expect(screen.queryByText('522M')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '回到今天' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '回到今天' }))
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('522M'))
    expect(screen.getByTestId('today-card')).toHaveTextContent('今天')
  })

  it('U-04 返工：全部模型缺价时当天/当月/某工具折合写 —，不写 $0', async () => {
    const model = tokens(50e6)
    const data = {
      month: '2026-12',
      today: '2026-12-20',
      earliestDate: '2026-12-20',
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {
        '2026-12-20': dayOf(
          50e6,
          { 'demo-noprice-model': model },
          { codex: { total: 50e6, models: { 'demo-noprice-model': model } } }
        ),
      },
      total: 50e6,
      complete: true,
      failedDays: 0,
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('50M'))
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 —')
    expect(screen.getByTestId('today-sub')).not.toHaveTextContent('$0')
    expect(screen.getByTestId('month-total')).toHaveTextContent('本月 50M · 按官方价约值 —')
    expect(screen.getByTestId('month-total')).not.toHaveTextContent('$0')
    const toolRows = Array.from(screen.getByTestId('month-mix').querySelectorAll('.uc-mrow--mix'))
    const codexRow = toolRows.find((row) => row.querySelector('.uc-mrow-name').textContent === 'Codex')
    expect(codexRow.querySelector('.uc-mrow-cost')).toHaveTextContent('—')
    expect(codexRow.querySelector('.uc-mrow-cost')).not.toHaveTextContent('$0')
  })

  it('U-04 复审：部分缺价时当天/当月写已知部分，工具行只写缺价', async () => {
    const known = tokens(60e6)
    const gpt = tokens(10e6)
    const missing = tokens(30e6)
    const data = {
      month: '2026-12',
      today: '2026-12-20',
      earliestDate: '2026-12-20',
      generatedAt: '2026-12-20T06:48:00.000Z',
      days: {
        '2026-12-20': dayOf(
          100e6,
          { 'claude-opus-5-5': known, 'gpt-6-astra': gpt, 'demo-noprice-model': missing },
          {
            claude: { total: 60e6, models: { 'claude-opus-5-5': known } },
            codex: { total: 40e6, models: { 'gpt-6-astra': gpt, 'demo-noprice-model': missing } },
          }
        ),
      },
      total: 100e6,
      complete: true,
      failedDays: 0,
    }
    install(data)
    render(<UsageMonitorPage isActive />)
    await waitFor(() => expect(screen.getByTestId('today-total')).toHaveTextContent('100M'))
    expect(screen.getByTestId('today-sub')).toHaveTextContent('按官方价约值 $340')
    expect(screen.getByTestId('month-total')).toHaveTextContent('本月 100M · 按官方价约值 $340')
    expect(screen.getByTestId('month-total')).not.toHaveTextContent('$0')
    const toolRows = Array.from(screen.getByTestId('month-mix').querySelectorAll('.uc-mrow--mix'))
    const claudeRow = toolRows.find((row) => row.querySelector('.uc-mrow-name').textContent === 'Claude Code')
    const codexRow = toolRows.find((row) => row.querySelector('.uc-mrow-name').textContent === 'Codex')
    expect(claudeRow.querySelector('.uc-mrow-cost')).toHaveTextContent('约值 $240')
    expect(codexRow).toHaveClass('uc-mrow--missing')
    expect(codexRow.querySelector('.uc-mrow-cost')).toHaveTextContent('缺价')
    expect(codexRow.querySelector('.uc-mrow-cost')).not.toHaveTextContent('$')
  })
})