/** 3.0.1 D4 订阅管理页（P-01～P-10）回归测试。 @module tests/planSubscriptionPage */
import React from 'react'
import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import PlanManagementPage from '../../src/pages/PlanManagementPage'
import { failedReasonText, formatMultiplier } from '../../src/pages/plan/planPresentation'

afterEach(() => {
  cleanup()
  delete window.electronAPI
  delete window.__testApi
  vi.clearAllMocks()
  vi.useRealTimers()
})

const TEMPLATES = [
  { id: 'claude', name: 'Claude Code', region: 'global', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
  { id: 'codex', name: 'Codex', region: 'global', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
  { id: 'google', name: 'Google AI（agy）', region: 'global', currency: 'USD', routes: [{ source: 'agy' }] },
  { id: 'zhipu', name: '智谱 GLM Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'zhipu' }] },
  { id: 'deepseek', name: 'DeepSeek', region: 'cn', currency: 'CNY', routes: [{ provider: 'deepseek' }] },
]

const makeCycle = (start, end, extra = {}) => ({
  id: `${start}:${end}:0`,
  start,
  end,
  price: 125,
  currency: 'USD',
  estimated: false,
  current: false,
  valueUSD: 0,
  multiplier: 0,
  breakevenDay: null,
  missingModels: [],
  failedSources: [],
  exchangeRate: 6.73,
  ...extra,
})

const CLAUDE_HISTORY = [
  makeCycle('2026-08-06', '2026-09-06', { valueUSD: 412, multiplier: 3.3, breakevenDay: 4 }),
  makeCycle('2026-11-06', '2026-12-06', { valueUSD: 4650, multiplier: 37.2, breakevenDay: 2 }),
  makeCycle('2026-12-06', '2027-01-06', { id: '2026-12-06:2027-01-06:0', current: true, valueUSD: 1843, multiplier: 14.7, breakevenDay: 2 }),
]
const CODEX_HISTORY = [
  makeCycle('2026-06-13', '2026-07-13', { price: 100, estimated: true, valueUSD: 370, multiplier: 3.7 }),
  makeCycle('2026-11-13', '2026-12-13', { price: 100, valueUSD: 1640, multiplier: 16.4, breakevenDay: 1 }),
  makeCycle('2026-12-13', '2027-01-13', { id: '2026-12-13:2027-01-13:0', price: 100, current: true, valueUSD: 953, multiplier: 9.5, breakevenDay: 1 }),
]

function makeApi(options = {}) {
  const templates = options.templates || TEMPLATES
  let plans = structuredClone(options.plans || [
    { id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
    { id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
  ])
  let catalog = { schemaVersion: 1, plans, templates }
  const today = options.today || '2026-12-20'
  const ledgers = structuredClone(options.ledgers || {
    claude: { price: 125, billingDay: 6, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: 125 }] },
    codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] },
  })
  const metadata = options.metadata || {
    claude: { type: 'Max', suggestedPrice: null, suggestedBillingDay: 6 },
    codex: { type: 'Pro', suggestedPrice: null, suggestedBillingDay: 13 },
  }
  const histories = options.histories || {
    claude: CLAUDE_HISTORY,
    codex: CODEX_HISTORY,
  }
  const unassignedData = options.unassigned || { unassigned: [], ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73 }
  const listeners = []
  const saveGates = []
  const api = {
    listPlanCatalog: vi.fn(async () => ({ success: true, data: structuredClone({ ...catalog, templates }) })),
    readPlan: vi.fn(async ({ planId, includeMetadata }) => {
      const plan = structuredClone(ledgers[planId] || { version: 0, cycles: [], stopped: false })
      const data = { plan, today }
      if (includeMetadata !== false) data.metadata = structuredClone(metadata[planId] || { type: '未知', suggestedPrice: null, suggestedBillingDay: null })
      return { success: true, data }
    }),
    queryPlan: vi.fn(async ({ planId, cycleId }) => {
      const plan = ledgers[planId] || { version: 0, cycles: [] }
      const history = histories[planId] || []
      const current = history.find((c) => c.id === cycleId) || history.at(-1)
      return {
        success: true,
        data: {
          version: plan.version,
          cycleId,
          total: current?.valueUSD ?? 0,
          models: [],
          missingCount: 0,
          exchangeRate: 6.73,
        },
      }
    }),
    planHistory: vi.fn(async ({ planId }) => ({ success: true, data: { planId, cycles: structuredClone(histories[planId] || []) } })),
    savePlan: vi.fn(async (payload) => {
      if (saveGates.length) await saveGates.shift().promise
      if (options.savePlanImpl) return options.savePlanImpl(payload, { ledgers, metadata, today })
      const plan = ledgers[payload.planId] || { version: 0, cycles: [], stopped: false }
      const next = { ...structuredClone(plan), price: payload.price, billingDay: payload.billingDay, autoRenew: payload.autoRenew ?? false, version: plan.version + 1 }
      if (next.cycles.length) next.cycles[next.cycles.length - 1].price = payload.price
      else {
        const day = String(payload.billingDay).padStart(2, '0')
        const start = `2026-12-${day}`
        const end = `2027-01-${day}`
        next.cycles.push({ id: `${start}:${end}:0`, start, end, price: payload.price })
      }
      ledgers[payload.planId] = next
      return { success: true, data: { plan: structuredClone(next), metadata: metadata[payload.planId], today } }
    }),
    actPlan: vi.fn(async ({ planId, action }) => {
      const plan = ledgers[planId]
      if (action === 'restart') {
        plan.stopped = false
        plan.billingDay = 20
        plan.cycles.push({ id: '2026-12-20:2027-01-20:1', start: '2026-12-20', end: '2027-01-20', price: plan.price })
        plan.version += 1
      }
      if (action === 'renew') {
        const last = plan.cycles.at(-1)
        plan.cycles.push({ id: `${last.end}:2027-02-13:1`, start: last.end, end: '2027-02-13', price: plan.price })
        plan.version += 1
      }
      if (action === 'stop') {
        plan.stopped = true
        plan.version += 1
      }
      return { success: true, data: { plan: structuredClone(plan), metadata: metadata[planId], today } }
    }),
    addPlan: vi.fn(async ({ templateId }) => {
      if (options.addPlanImpl) return options.addPlanImpl(templateId, { get catalog() { return catalog }, templates })
      const template = templates.find((t) => t.id === templateId)
      const id = `p-${templateId}00000001`
      plans = [...plans, { id, templateId, name: template.name, currency: template.currency, routes: structuredClone(template.routes) }]
      catalog = { ...catalog, plans }
      ledgers[id] = { version: 0, cycles: [], stopped: false }
      return { success: true, data: structuredClone(catalog) }
    }),
    updatePlan: vi.fn(async ({ planId, ...patch }) => {
      plans = plans.map((plan) => (plan.id === planId ? { ...plan, ...patch } : plan))
      catalog = { ...catalog, plans }
      return { success: true, data: structuredClone(catalog) }
    }),
    removePlan: vi.fn(async () => ({ success: true, data: structuredClone(catalog) })),
    assignChannel: vi.fn(async ({ planId, source, provider }) => {
      plans = plans.map((plan) => ({
        ...plan,
        routes: plan.id === planId
          ? [...plan.routes, { pinned: true, source, ...(provider ? { provider } : {}) }]
          : plan.routes,
      }))
      catalog = { ...catalog, plans }
      return { success: true, data: structuredClone(catalog) }
    }),
    setChannelPayg: vi.fn(async ({ source, provider, payg }) => {
      catalog = {
        ...catalog,
        payg: [...(catalog.payg || []).filter((x) => !(x.source === source && (x.provider || '') === (provider || ''))), ...(payg ? [{ source, ...(provider ? { provider } : {}) }] : [])],
      }
      return { success: true, data: structuredClone(catalog) }
    }),
    queryUnassignedUsage: vi.fn(async () => ({ success: true, data: structuredClone(typeof unassignedData === 'function' ? unassignedData() : unassignedData) })),
    getPlanKeyHints: vi.fn(async () => ({ success: true, data: [] })),
    setPlanLocalPrice: vi.fn(async () => ({ success: true, data: {} })),
    onUsageStatisticsChanged: vi.fn((callback) => {
      listeners.push(callback)
      return () => {
        const index = listeners.indexOf(callback)
        if (index >= 0) listeners.splice(index, 1)
      }
    }),
    emitStats: (payload = { revision: 2 }) => listeners.forEach((callback) => callback(payload)),
  }
  if (options.calendar) {
    api.aggregateUsageCalendar = vi.fn(async (params) => ({
      success: true,
      data: structuredClone(typeof options.calendar === 'function' ? options.calendar(params) : options.calendar),
    }))
  }
  api.__plansCount = () => plans.length
  window.electronAPI = api
  window.__testApi = api
  return { api, saveGates, setPlans: (next) => { plans = next; catalog = { ...catalog, plans } } }
}

async function visit() {
  render(<PlanManagementPage />)
  await screen.findByText('我的订阅')
  const api = window.__testApi
  const count = api?.__plansCount?.() ?? 0
  if (count > 0) {
    await waitFor(() => expect(api.readPlan.mock.calls.length).toBeGreaterThanOrEqual(count))
    if (api.planHistory) await waitFor(() => expect(api.planHistory.mock.calls.length).toBeGreaterThanOrEqual(count))
  }
  await waitFor(() => expect(document.querySelector('.plan-sk')).toBeNull())
  await act(async () => {})
}

function cards() {
  return screen.getAllByTestId('plan-card')
}
function cardOf(name) {
  return cards().find((card) => within(card).queryByText(name))
}
function openPrice(card) {
  fireEvent.click(within(card).getByRole('button', { name: /改价格|填订阅费/ }))
}

it('P-01 日常：名字、标签、本期倍数、回本副行、往期细柱；点往期柱换那一期，再点回到本期', async () => {
  makeApi()
  await visit()
  const claude = cardOf('Claude Max')
  expect(within(claude).getByText('还剩 17 天')).toHaveClass('np-tag--gray')
  expect(claude.querySelector('.plan-hero').textContent).toBe('14.7×')
  expect(within(claude).getByText('扣费后第 2 天回本')).toHaveClass('plan-ok')
  expect(within(claude).getByText('按官方价约值 $1,843 / 订阅费 $125')).toBeVisible()
  expect(within(claude).getByRole('button', { name: '改价格' })).toBeVisible()

  const bars = within(claude).getAllByTestId('plan-past-bar')
  expect(bars).toHaveLength(3)
  expect(bars[2]).toHaveClass('on')
  expect(bars[2]).toHaveTextContent('本期')
  expect(bars[0]).toHaveTextContent('8月')
  expect(bars[0]).toHaveTextContent('3.3×')
  // 柱高 4～32
  const heights = bars.map((bar) => parseInt(bar.querySelector('.plan-pb i').style.height, 10))
  expect(Math.max(...heights)).toBe(32)
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(4)

  fireEvent.click(bars[0])
  expect(claude.querySelector('.plan-hero').textContent).toBe('3.3×')
  expect(within(claude).getByText('08.06–09.06')).toBeVisible()
  expect(within(claude).getByRole('button', { name: '回到本期' })).toBeVisible()
  expect(within(claude).getByText('扣费后第 4 天回本')).toBeVisible()
  expect(within(claude).getByText('按官方价约值 $412 / 订阅费 $125')).toBeVisible()
  expect(within(claude).getAllByTestId('plan-past-bar')[0]).toHaveClass('on')
  expect(within(claude).getAllByTestId('plan-past-bar')[2]).not.toHaveClass('on')

  fireEvent.click(within(claude).getByRole('button', { name: '回到本期' }))
  expect(claude.querySelector('.plan-hero').textContent).toBe('14.7×')
  expect(within(claude).queryByRole('button', { name: '回到本期' })).toBeNull()
})

it('动-02.2 动-02.4 倍数旁边一直写着这期从哪天到哪天，点往期换成那期的日期', async () => {
  makeApi()
  await visit()
  const claude = cardOf('Claude Max')
  const when = () => claude.querySelector('.plan-hero-row .plan-when')
  expect(when()).toHaveTextContent('12.06–01.06')
  expect(when()).toBeVisible()
  expect(within(claude).queryByRole('button', { name: '回到本期' })).toBeNull()
  fireEvent.click(within(claude).getAllByTestId('plan-past-bar')[0])
  expect(when()).toHaveTextContent('08.06–09.06')
  fireEvent.click(within(claude).getByRole('button', { name: '回到本期' }))
  expect(when()).toHaveTextContent('12.06–01.06')
})

it('P-01 估算的往期柱下标「X月·估」，选中不跨页保留', async () => {
  makeApi()
  await visit()
  const codex = cardOf('ChatGPT Pro')
  const bars = within(codex).getAllByTestId('plan-past-bar')
  expect(bars[0]).toHaveTextContent('6月·估')
  fireEvent.click(bars[0])
  expect(within(codex).getByText('06.13–07.13')).toBeVisible()
  cleanup()
  render(<PlanManagementPage />)
  await screen.findByText('我的订阅')
  const codexAgain = cardOf('ChatGPT Pro')
  await waitFor(() => expect(within(codexAgain).getAllByText('9.5×').length).toBeGreaterThan(0))
  expect(within(codexAgain).queryByRole('button', { name: '回到本期' })).toBeNull()
})

it('P-01 人民币套餐按这期汇率折成美元算倍数与订阅费', async () => {
  makeApi({
    plans: [
      { id: 'p-zhipu00000001', templateId: 'zhipu', name: '智谱 GLM Coding Plan', currency: 'CNY', routes: [{ provider: 'zhipu' }] },
    ],
    ledgers: {
      'p-zhipu00000001': { price: 100, billingDay: 1, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-01:2027-01-01:0', start: '2026-12-01', end: '2027-01-01', price: 100 }] },
    },
    histories: {
      'p-zhipu00000001': [makeCycle('2026-12-01', '2027-01-01', { price: 100, current: true, exchangeRate: 6.73, valueUSD: 1400, multiplier: 94.2, breakevenDay: 1 })],
    },
    metadata: { 'p-zhipu00000001': { type: '未知', suggestedPrice: null, suggestedBillingDay: null } },
  })
  await visit()
  const card = cardOf('智谱 GLM Coding Plan')
  expect(within(card).getByText('94.2×')).toBeVisible()
  expect(within(card).getByText('按官方价约值 $1,400 / 订阅费 $14.86')).toBeVisible()
})

it('P-02 这期还没回本：副行橙字写第几天、还差多少回本，往期没回本的柱橙色', async () => {
  makeApi({
    histories: {
      claude: [
        makeCycle('2026-11-06', '2026-12-06', { valueUSD: 60, multiplier: 0.5 }),
        makeCycle('2026-12-06', '2027-01-06', { current: true, valueUSD: 50, multiplier: 0.4, breakevenDay: null }),
      ],
      codex: CODEX_HISTORY,
    },
  })
  await visit()
  const claude = cardOf('Claude Max')
  const shortfall = within(claude).getByText('第 15 天，还差 $75 回本')
  expect(shortfall).toHaveClass('plan-warn')
  const bars = within(claude).getAllByTestId('plan-past-bar')
  expect(bars[0]).toHaveClass('under')
  expect(bars[0]).toHaveClass('plan-pbar')
  expect(bars[1]).toHaveClass('under')
})

it('P-03 刚装好没填价：显示还没填订阅费、本月用量/折合提示、填订阅费按钮；扣费日预填 Codex 档位', async () => {
  const calendar = {
    today: '2026-12-20',
    days: {
      '2026-12-10': {
        status: 'ready',
        total: 1_000_000,
        sources: { claude: { total: 1_000_000, models: { 'Claude Opus 5.5': { input: 1_000_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 1_000_000 } } } },
      },
    },
  }
  makeApi({
    plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Code 订阅', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] }],
    ledgers: { claude: { version: 0, cycles: [], stopped: false } },
    histories: { claude: [] },
    metadata: { claude: { type: '未知', suggestedPrice: null, suggestedBillingDay: null } },
    calendar,
  })
  await visit()
  const card = cardOf('Claude Code 订阅')
  expect(within(card).getByText('没填订阅费')).toBeVisible()
  expect(within(card).getByText('还没填订阅费')).toBeVisible()
  expect(await within(card).findByText(/填了以后显示这一期值回几倍。本月 12\.01 起已用 1M，按官方价约值 \$4；填了扣费日再按本期算/)).toBeVisible()
  expect(within(card).getByRole('button', { name: '填订阅费' })).toBeVisible()
})

it('P-03 Codex 卡预填档位、价格、扣费日，按扣费日算本期已用', async () => {
  const calendar = {
    today: '2026-12-20',
    days: {
      '2026-12-05': {
        status: 'ready',
        total: 999_000,
        sources: { codex: { total: 999_000, models: { 'GPT-6.1 Sol': { input: 999_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 999_000 } } } },
      },
      '2026-12-14': {
        status: 'ready',
        total: 2_000_000,
        sources: { codex: { total: 2_000_000, models: { 'GPT-6.1 Sol': { input: 2_000_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 2_000_000 } } } },
      },
    },
  }
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [] },
    metadata: { codex: { type: 'Pro', suggestedPrice: 20, suggestedBillingDay: 13 } },
    calendar,
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(await within(card).findByText(/本期 12\.13 起已用 2M，按官方价约值 \$4/)).toBeVisible()
  openPrice(card)
  const pop = screen.getByTestId('plan-price-popover')
  expect(within(pop).getByLabelText('订阅费')).toHaveValue('20')
  expect(within(pop).getByLabelText('扣费日')).toHaveValue('13')
  expect(within(pop).getByText('Pro')).toBeVisible()
  expect(within(pop).getByText('Codex · OpenAI')).toBeVisible()
})

it('P-04 部分缺价：标签缺价、至少 X×、橙点原因、补价格；保存调 setPlanLocalPrice 并重取历史', async () => {
  const history = [
    makeCycle('2026-12-06', '2027-01-06', {
      price: 100, current: true, valueUSD: 450, multiplier: 4.5,
      breakevenDay: 2, missingModels: ['GPT-6.3 Astra'],
    }),
  ]
  const apiSetup = makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: history },
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('缺价')).toHaveClass('np-tag--orange')
  expect(within(card).getByText('至少 4.5×')).toBeVisible()
  expect(within(card).getByText('GPT-6.3 Astra 没有 API 价')).toHaveClass('np-st warn')
  fireEvent.click(within(card).getByRole('button', { name: '补价格' }))
  const pop = screen.getByTestId('plan-missing-price-popover')
  for (const [suffix, value] of [['输入价', '8'], ['输出价', '40'], ['缓存读价', '0.4'], ['缓存写价', '10']]) {
    fireEvent.change(within(pop).getByLabelText(`GPT-6.3 Astra ${suffix}`), { target: { value } })
  }
  const callsBefore = apiSetup.api.planHistory.mock.calls.length
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(apiSetup.api.setPlanLocalPrice).toHaveBeenCalledWith({
    model: 'GPT-6.3 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
  }))
  expect(await screen.findByText('价格已保存')).toBeVisible()
  await waitFor(() => expect(apiSetup.api.planHistory.mock.calls.length).toBeGreaterThan(callsBefore))
})

it('P-04 全缺价：标签缺价、主角—、副行算不出这期的比例、补价格', async () => {
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: null, multiplier: null, missingModels: ['GPT-6.3 Astra', 'GPT-6.2 Sol'] })] },
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('缺价')).toHaveClass('np-tag--orange')
  expect(within(card).getByText('—')).toHaveClass('np-hero-num')
  expect(within(card).getByText('算不出这期的比例')).toBeVisible()
  expect(within(card).getByText(/这期用的 GPT-6\.3 Astra、GPT-6\.2 Sol 没有 API 价；补上以后显示值回几倍/)).toBeVisible()
  expect(within(card).getByRole('button', { name: '补价格' })).toBeVisible()
})

it('P-05 一个工具读不出：标签读不出、主角—、红字原因和重试；重试触发重读', async () => {
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: null, multiplier: null, failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }] })] },
    calendar: { today: '2026-12-20', days: {} },
  })
  const { api } = { api: window.electronAPI }
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('读不出')).toHaveClass('np-tag--red')
  expect(within(card).getByText('—')).toBeVisible()
  expect(within(card).getByText('Codex 的记录读不出：没有权限读 ~/.codex/sessions')).toBeVisible()
  const before = api.planHistory.mock.calls.length
  const beforeCalendar = api.aggregateUsageCalendar.mock.calls.length
  fireEvent.click(within(card).getByRole('button', { name: '重试' }))
  await waitFor(() => expect(api.planHistory.mock.calls.length).toBeGreaterThan(before))
  expect(api.aggregateUsageCalendar.mock.calls.length).toBeGreaterThan(beforeCalendar)
  expect(api.aggregateUsageCalendar.mock.calls.at(-1)[0]).toMatchObject({ month: '2026-12', retryDate: '2026-12-20' })
})

it('P-05 错原因文案按月 / 其他错误码，unverifiable 也显示读不出', async () => {
  globalThis.window = window
  expect(failedReasonText({ code: 'EPERM', path: '~/.codex/sessions' })).toBe('没有权限读 ~/.codex/sessions')
  expect(failedReasonText({ code: 'EIO', path: '~/.codex/sessions' })).toBe('读取出错（EIO）')
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: null, multiplier: null, unverifiable: true })] },
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('读不出')).toBeVisible()
  expect(within(card).getByText('—')).toBeVisible()
  expect(within(card).getByText('这期的记录分不出工具，算不出比例')).toBeVisible()
})

it('P-06 一张卡多个状态只显示一个标签，按 读不出 ＞ 没填订阅费 ＞ 缺价 ＞ 快到期 排优先级', async () => {
  // 读不出 ＞ 没填订阅费：账本没设过，但历史里本期来源读不出
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: null, multiplier: null, failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }], missingModels: ['GPT-6.3 Astra'] })] },
    metadata: { codex: { type: 'Pro', suggestedPrice: null, suggestedBillingDay: 13 } },
  })
  await visit()
  let card = cardOf('ChatGPT Pro')
  expect(within(card).getByTestId('plan-card-tag')).toHaveTextContent('读不出')
  expect(within(card).queryByText('没填订阅费')).toBeNull()
  expect(within(card).queryByText('缺价')).toBeNull()
  expect(within(card).getByRole('button', { name: '填订阅费' })).toBeVisible()
  cleanup()

  // 没填订阅费 ＞ 缺价：历史里有缺价模型但账本没设过
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: null, multiplier: null, missingModels: ['GPT-6.3 Astra'] })] },
    metadata: { codex: { type: 'Pro', suggestedPrice: null, suggestedBillingDay: 13 } },
  })
  await visit()
  card = cardOf('ChatGPT Pro')
  expect(within(card).getByTestId('plan-card-tag')).toHaveTextContent('没填订阅费')
  expect(within(card).queryByText('缺价')).toBeNull()
  cleanup()

  // 缺价 ＞ 快到期
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: false, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2026-12-22', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2026-12-22', { price: 100, current: true, valueUSD: 450, multiplier: 4.5, missingModels: ['GPT-6.3 Astra'] })] },
  })
  await visit()
  card = cardOf('ChatGPT Pro')
  expect(within(card).getByTestId('plan-card-tag')).toHaveTextContent('缺价')
  expect(within(card).queryByText(/还剩 2 天/)).toBeNull()
  cleanup()

  // 快到期（剩 2 天橙），剩 4 天灰
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: false, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2026-12-22:0', start: '2026-12-13', end: '2026-12-22', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2026-12-22', { price: 100, current: true, valueUSD: 953, multiplier: 9.5, breakevenDay: 1 })] },
  })
  await visit()
  card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('还剩 2 天')).toHaveClass('np-tag--orange')
  cleanup()

  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: false, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2026-12-24:0', start: '2026-12-13', end: '2026-12-24', price: 100 }] } },
    histories: { codex: [makeCycle('2026-12-13', '2026-12-24', { price: 100, current: true, valueUSD: 953, multiplier: 9.5, breakevenDay: 1 })] },
  })
  await visit()
  card = cardOf('ChatGPT Pro')
  expect(within(card).getByText('还剩 4 天')).toHaveClass('np-tag--gray')
})

it('P-07 本机没有订阅：整块状态还没有订阅 + 添加订阅', async () => {
  const { api } = makeApi({ plans: [], ledgers: {}, histories: {}, metadata: {} })
  render(<PlanManagementPage />)
  expect(await screen.findByText('还没有订阅')).toBeVisible()
  expect(screen.getByText('本机没认出订阅，也还没有用量记录')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  expect(screen.getByTestId('plan-add-popover')).toBeVisible()
  expect(api.listPlanCatalog).toBeDefined()
})

it('P-08 没算进订阅的用量：逐行显示原因（分不清橙字）和金额；菜单可归到订阅、按量付费、改回、添加订阅', async () => {
  const unassigned = {
    unassigned: [
      { channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' },
      { channel: 'dsh:deepseek', source: 'dsh', provider: 'deepseek', tokens: 746_000_000, total: 7, models: [], missingCount: 0, reason: 'needs-provider' },
      { channel: 'zcode:baiduqianfan', source: 'zcode', provider: 'baiduqianfan', tokens: 200_000, total: 0.07, models: [], missingCount: 0, reason: 'payg' },
    ],
    ambiguous: [
      { channel: 'codepal:zhipu', source: 'codepal', provider: 'zhipu', tokens: 500_000, total: 0.5, models: [], missingCount: 0, reason: 'explicit-only' },
      { channel: 'claude:x:y', source: 'claude', provider: 'anthropic', tokens: 100_000, total: 0.2, models: [], missingCount: 0, reason: 'tie' },
    ],
    failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  const setup = makeApi({ unassigned })
  await visit()
  expect(await screen.findByText('没算进订阅的用量')).toBeVisible()
  expect(screen.getByText('本月')).toBeVisible()
  const agyRow = screen.getAllByTestId('plan-unassigned-row').find((row) => within(row).queryByText('Antigravity · Google'))
  expect(within(agyRow).getByText('本机没有对应的订阅')).toBeVisible()
  expect(within(agyRow).getByText(/约值 \$428/)).toBeVisible()
  expect(within(agyRow).getByText(/3M/)).toBeVisible()
  const dshRow = screen.getAllByTestId('plan-unassigned-row').find((row) => within(row).queryByText('DeepSeek Harness · DeepSeek'))
  expect(within(dshRow).getByText('记录里分不清走 DeepSeek Harness 官方还是千帆（旧记录没写供应商）')).toHaveClass('warn')
  const codePalRow = screen.getAllByTestId('plan-unassigned-row').find((row) => within(row).queryByText('CodePal 后台调用 · 智谱'))
  expect(within(codePalRow).getByText('记录里分不清是订阅还是按量（CodePal 后台调用）')).toHaveClass('warn')
  const tieRow = screen.getAllByTestId('plan-unassigned-row').find((row) => within(row).queryByText('Claude Code · Anthropic'))
  expect(within(tieRow).getByText('两份订阅都对得上，分不清算哪份')).toHaveClass('warn')
  const paygRow = screen.getAllByTestId('plan-unassigned-row').find((row) => within(row).queryByText('ZCode · 百度千帆'))
  expect(within(paygRow).getByText('你选了按量付费')).toBeVisible()
  expect(within(paygRow).getByRole('button', { name: /按量付费/ })).toBeVisible()

  // 归到订阅
  fireEvent.click(within(agyRow).getByRole('button', { name: '归到…' }))
  const menu = screen.getByTestId('plan-assign-menu')
  expect(within(menu).getAllByText('算进这份订阅的比例').length).toBe(2)
  fireEvent.click(within(menu).getByText('Claude Max'))
  await waitFor(() => expect(setup.api.assignChannel).toHaveBeenCalledWith({ planId: 'claude', source: 'agy', provider: 'google' }))
  expect(await screen.findByText('已归到「Claude Max」')).toBeVisible()
  await waitFor(() => expect(setup.api.queryUnassignedUsage.mock.calls.length).toBeGreaterThan(1))

  // 按量付费
  fireEvent.click(within(dshRow).getByRole('button', { name: '归到…' }))
  fireEvent.click(within(screen.getByTestId('plan-assign-menu')).getByText('按量付费'))
  await waitFor(() => expect(setup.api.setChannelPayg).toHaveBeenCalledWith({ source: 'dsh', provider: 'deepseek', payg: true }))
  expect(await screen.findByText('已标成按量付费')).toBeVisible()

  // 按量付费行 → 改回没归属
  fireEvent.click(within(paygRow).getByRole('button', { name: /按量付费/ }))
  const paygMenu = screen.getByTestId('plan-assign-menu')
  expect(within(paygMenu).getByText('不算进任何订阅')).toBeVisible()
  fireEvent.click(within(paygMenu).getByText('改回没归属'))
  await waitFor(() => expect(setup.api.setChannelPayg).toHaveBeenCalledWith({ source: 'zcode', provider: 'baiduqianfan', payg: false }))
  expect(await screen.findByText('已改回没归属')).toBeVisible()

  // 添加订阅… → 预选能对上的模板
  fireEvent.click(within(agyRow).getByRole('button', { name: '归到…' }))
  fireEvent.click(within(screen.getByTestId('plan-assign-menu')).getByText('添加订阅…'))
  const pop = screen.getByTestId('plan-add-popover')
  expect(within(pop).getByLabelText('哪家')).toHaveValue('google')
  expect(within(pop).getByText(/会把本机检测到的 Antigravity · Google 算进来：本月 3M/)).toBeVisible()
})

it('P-09 改价格：保存中按钮禁用→已保存 Toast，弹层关闭', async () => {
  const setup = makeApi()
  await visit()
  const claude = cardOf('Claude Max')
  openPrice(claude)
  const pop = screen.getByTestId('plan-price-popover')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '200' } })
  let finish
  const original = setup.api.savePlan.getMockImplementation()
  setup.api.savePlan.mockImplementation((payload) => new Promise((resolve) => { finish = () => resolve(original(payload)) }))
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(within(pop).getByRole('button', { name: '保存中…' })).toBeDisabled())
  await act(async () => finish())
  expect(await screen.findByText('已保存')).toBeVisible()
  await waitFor(() => expect(screen.queryByTestId('plan-price-popover')).toBeNull())
  expect(setup.api.savePlan.mock.calls[0][0]).toMatchObject({ planId: 'claude', price: 200, billingDay: 6 })
})

it('P-09 保存失败：弹层内红字原因，填的数保留，Toast 红点；添加失败同样保留输入', async () => {
  const setup = makeApi()
  setup.api.savePlan.mockResolvedValue({ success: false, error: 'EIO' })
  await visit()
  const claude = cardOf('Claude Max')
  openPrice(claude)
  const pop = screen.getByTestId('plan-price-popover')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '200' } })
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  expect(await screen.findByText('没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次')).toBeVisible()
  expect(within(pop).getByLabelText('订阅费')).toHaveValue('200')
  expect(screen.getByTestId('plan-price-popover')).toBeVisible()
  expect(await screen.findByText('保存失败')).toBeVisible()
  cleanup()

  const setup2 = makeApi({ addPlanImpl: async () => ({ success: false, error: 'EIO' }) })
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const add = screen.getByTestId('plan-add-popover')
  fireEvent.change(within(add).getByLabelText('订阅费'), { target: { value: '19.99' } })
  fireEvent.click(within(add).getByRole('button', { name: '添加' }))
  expect(await within(add).findByText('没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次')).toBeVisible()
  expect(within(add).getByLabelText('订阅费')).toHaveValue('19.99')
  expect(setup2.api.addPlan).toHaveBeenCalledWith({ templateId: 'google' })
  expect(await screen.findByText('保存失败')).toBeVisible()
})

it('P-09 添加订阅成功：addPlan → 对新卡 savePlan 存价格和扣费日 → 已添加 X Toast', async () => {
  const setup = makeApi()
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  expect(within(pop).getByText('本机还没检测到这家的用量')).toBeVisible()
  fireEvent.change(within(pop).getByLabelText('哪家'), { target: { value: 'google' } })
  fireEvent.change(within(pop).getByLabelText('币种'), { target: { value: 'USD' } })
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '19.99' } })
  fireEvent.change(within(pop).getByLabelText('扣费日'), { target: { value: '6' } })
  fireEvent.click(within(pop).getByRole('button', { name: '添加' }))
  await waitFor(() => expect(setup.api.addPlan).toHaveBeenCalledWith({ templateId: 'google' }))
  await waitFor(() => expect(setup.api.savePlan).toHaveBeenCalledWith(expect.objectContaining({
    planId: 'p-google00000001', price: 19.99, billingDay: 6, autoRenew: false, expectedVersion: 0,
  })))
  expect(await screen.findByText('已添加 Google AI（agy）')).toBeVisible()
  await waitFor(() => expect(screen.queryByTestId('plan-add-popover')).toBeNull())
  expect(await screen.findByText('Google AI（agy）')).toBeVisible()
  const addedCard = await waitFor(() => cardOf('Google AI（agy）'))
  expect(within(addedCard).getByRole('button', { name: '改价格' })).toBeVisible()
  expect(within(addedCard).queryByText('没填订阅费')).toBeNull()
})

it('P-10 非法输入：输入框红边并提示，两个弹层都不提交', async () => {
  const setup = makeApi()
  await visit()
  const claude = cardOf('Claude Max')
  openPrice(claude)
  const pop = screen.getByTestId('plan-price-popover')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '0' } })
  fireEvent.change(within(pop).getByLabelText('扣费日'), { target: { value: '40' } })
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  expect(within(pop).getByLabelText('订阅费')).toHaveAttribute('aria-invalid', 'true')
  expect(within(pop).getByLabelText('扣费日')).toHaveAttribute('aria-invalid', 'true')
  expect(within(pop).getByText('订阅费要填大于 0 的数字')).toBeVisible()
  expect(within(pop).getByText('扣费日填 1 到 31')).toBeVisible()
  expect(setup.api.savePlan).not.toHaveBeenCalled()
  cleanup()

  const setup2 = makeApi()
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const add = screen.getByTestId('plan-add-popover')
  fireEvent.change(within(add).getByLabelText('订阅费'), { target: { value: '-1' } })
  fireEvent.change(within(add).getByLabelText('扣费日'), { target: { value: '0' } })
  fireEvent.click(within(add).getByRole('button', { name: '添加' }))
  expect(within(add).getByLabelText('订阅费')).toHaveAttribute('aria-invalid', 'true')
  expect(within(add).getByLabelText('扣费日')).toHaveAttribute('aria-invalid', 'true')
  expect(within(add).getByText('订阅费要填大于 0 的数字')).toBeVisible()
  expect(within(add).getByText('扣费日填 1 到 31')).toBeVisible()
  expect(setup2.api.addPlan).not.toHaveBeenCalled()
  expect(setup2.api.savePlan).not.toHaveBeenCalled()
})

it('P-10 有扣费日但价格为空也不提交；Enter 保存同样校验', async () => {
  const setup = makeApi()
  await visit()
  const claude = cardOf('Claude Max')
  openPrice(claude)
  const pop = screen.getByTestId('plan-price-popover')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '' } })
  fireEvent.keyDown(within(pop).getByLabelText('订阅费'), { key: 'Enter' })
  expect(within(pop).getByText('订阅费要填大于 0 的数字')).toBeVisible()
  expect(setup.api.savePlan).not.toHaveBeenCalled()
})

it('formatMultiplier 一位小数、≥100 取整；折合美元按定稿格式', () => {
  expect(formatMultiplier(14.74)).toBe('14.7×')
  expect(formatMultiplier(37.2)).toBe('37.2×')
  expect(formatMultiplier(99.94)).toBe('99.9×')
  expect(formatMultiplier(100)).toBe('100×')
  expect(formatMultiplier(123.4)).toBe('123×')
  expect(formatMultiplier(null)).toBe('—')
})
it('返工1 统计变化连续两次：往期和没算进订阅的用量各重取两次', async () => {
  const unassigned = {
    unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' }],
    ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  const setup = makeApi({
    plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] }],
    ledgers: { claude: { price: 125, billingDay: 6, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: 125 }] } },
    histories: { claude: CLAUDE_HISTORY },
    unassigned,
  })
  await visit()
  await waitFor(() => expect(setup.api.queryUnassignedUsage).toHaveBeenCalled())
  await act(async () => {})
  const historyBefore = setup.api.planHistory.mock.calls.length
  const unassignedBefore = setup.api.queryUnassignedUsage.mock.calls.length
  for (const revision of [2, 3]) {
    await act(async () => {
      setup.api.emitStats({ revision })
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  await waitFor(() => expect(setup.api.planHistory.mock.calls.length).toBeGreaterThanOrEqual(historyBefore + 2))
  await waitFor(() => expect(setup.api.queryUnassignedUsage.mock.calls.length).toBeGreaterThanOrEqual(unassignedBefore + 2))
  expect(setup.api.planHistory.mock.calls.length).toBe(historyBefore + 2)
  expect(setup.api.queryUnassignedUsage.mock.calls.length).toBe(unassignedBefore + 2)
})

it('返工1 没有订阅时统计变化也让没算进订阅的用量重取两次，卸载后退订', async () => {
  const unassigned = {
    unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' }],
    ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  const setup = makeApi({ plans: [], ledgers: {}, histories: {}, metadata: {}, unassigned })
  const view = render(<PlanManagementPage />)
  expect(await screen.findByText('还没有订阅')).toBeVisible()
  await waitFor(() => expect(setup.api.queryUnassignedUsage).toHaveBeenCalled())
  await act(async () => {})
  const before = setup.api.queryUnassignedUsage.mock.calls.length
  for (const revision of [2, 3]) {
    await act(async () => {
      setup.api.emitStats({ revision })
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  await waitFor(() => expect(setup.api.queryUnassignedUsage.mock.calls.length).toBeGreaterThanOrEqual(before + 2))
  expect(setup.api.queryUnassignedUsage.mock.calls.length).toBe(before + 2)
  const after = setup.api.queryUnassignedUsage.mock.calls.length
  view.unmount()
  setup.api.emitStats({ revision: 4 })
  await act(async () => {})
  expect(setup.api.queryUnassignedUsage.mock.calls.length).toBe(after)
})

it('返工2 添加订阅弹层「每月」一行：币种下拉窄、价格输入占剩余宽度，样式和结构都在弹层内', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/plan/plan.css'), 'utf8')
  expect(css).toMatch(/\.plan-fee-row\s+\.plan-currency-select\s*\{[^}]*width:\s*110px/)
  expect(css).toMatch(/\.plan-fee-row\s+\.plan-currency-select\s*\{[^}]*flex:\s*none/)
  expect(css).toMatch(/\.plan-fee-row\s+\.plan-price-input\s*\{[^}]*flex:\s*1/)
  expect(css).toMatch(/\.plan-add-pop\s*\{[^}]*width:\s*270px/)
  makeApi()
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  const feeRow = within(pop).getByText('每月').closest('.plan-pop-row')
  const fee = feeRow.querySelector('.plan-fee-row')
  const currency = fee.querySelector('.plan-currency-select')
  const price = fee.querySelector('.plan-price-input')
  expect(currency).not.toBeNull()
  expect(price).not.toBeNull()
  expect(currency.querySelector('select')).toHaveAttribute('aria-label', '币种')
  expect(price.querySelector('input')).toHaveAttribute('aria-label', '订阅费')
  expect(fee.querySelectorAll(':scope > .plan-in')).toHaveLength(2)
})

it('返工3 顶部添加订阅默认选有没算进订阅用量且还没加过的那家（已有 Claude Code + agy 用量 → Google AI）', async () => {
  const unassigned = {
    unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' }],
    ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  makeApi({
    plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] }],
    ledgers: { claude: { price: 125, billingDay: 6, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: 125 }] } },
    histories: { claude: CLAUDE_HISTORY },
    unassigned,
  })
  await visit()
  expect(await screen.findByText('Antigravity · Google')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  expect(within(pop).getByLabelText('哪家')).toHaveValue('google')
  expect(within(pop).getByText('会把本机检测到的 Antigravity · Google 算进来：本月 3M')).toBeVisible()
})


it('审核2-1 选中的期统计中：主角统计中、副行提示稍后更新，柱顶写…，不显示横杠和约值横杠', async () => {
  const history = [
    makeCycle('2026-11-13', '2026-12-13', { price: 100, valueUSD: 953, multiplier: 9.5, breakevenDay: 1 }),
    makeCycle('2026-12-13', '2027-01-13', { id: '2026-12-13:2027-01-13:0', price: 100, current: true, pending: true, valueUSD: null, multiplier: null, breakevenDay: null }),
  ]
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: history },
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(card.querySelector('.plan-hero').textContent).toBe('统计中')
  expect(card.querySelector('.plan-hero').textContent).not.toContain('×')
  expect(within(card).getByText('这期还在统计，稍后自动更新')).toBeVisible()
  expect(within(card).queryByText(/按官方价约值 —/)).toBeNull()
  const bars = within(card).getAllByTestId('plan-past-bar')
  expect(bars).toHaveLength(2)
  expect(bars[1].querySelector('.plan-pv').textContent).toBe('…')
  expect(bars[0].querySelector('.plan-pv').textContent).toBe('9.5×')
})

it('审核2-2 人民币卡没有汇率：倍数、还差、回本都是—，订阅费按原币种显示', async () => {
  makeApi({
    plans: [{ id: 'p-zhipu00000001', templateId: 'zhipu', name: '智谱 GLM Coding Plan', currency: 'CNY', routes: [{ provider: 'zhipu' }] }],
    ledgers: { 'p-zhipu00000001': { price: 100, billingDay: 1, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-01:2027-01-01:0', start: '2026-12-01', end: '2027-01-01', price: 100 }] } },
    histories: { 'p-zhipu00000001': [makeCycle('2026-12-01', '2027-01-01', { price: 100, current: true, exchangeRate: null, valueUSD: 225, multiplier: 2.25, breakevenDay: 2 })] },
    metadata: { 'p-zhipu00000001': { type: '未知', suggestedPrice: null, suggestedBillingDay: null } },
  })
  await visit()
  const card = cardOf('智谱 GLM Coding Plan')
  expect(card.querySelector('.plan-hero').textContent).toBe('—')
  expect(within(card).getByText('按官方价约值 $225 / 订阅费 ¥100')).toBeVisible()
  expect(within(card).queryByText(/第 2 天/)).toBeNull()
  expect(within(card).queryByText(/还差/)).toBeNull()
})

it('审核2-3 添加订阅第二步失败后重试只对刚建好的卡重试 savePlan，不重复 addPlan，也不换模板', async () => {
  const setup = makeApi()
  const originalSave = setup.api.savePlan.getMockImplementation()
  let attempts = 0
  setup.api.savePlan.mockImplementation(async (payload) => {
    if (payload.planId === 'p-google00000001' && attempts++ === 0) return { success: false, error: 'EIO' }
    return originalSave(payload)
  })
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  expect(within(pop).getByLabelText('哪家')).toHaveValue('google')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '19.99' } })
  fireEvent.change(within(pop).getByLabelText('扣费日'), { target: { value: '6' } })
  fireEvent.click(within(pop).getByRole('button', { name: '添加' }))
  expect(await within(pop).findByText('没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次')).toBeVisible()
  expect(setup.api.addPlan).toHaveBeenCalledTimes(1)
  expect(within(pop).getByLabelText('哪家')).toHaveValue('google')
  expect(within(pop).getByLabelText('订阅费')).toHaveValue('19.99')
  fireEvent.click(within(pop).getByRole('button', { name: '添加' }))
  await waitFor(() => expect(setup.api.savePlan).toHaveBeenCalledTimes(2))
  expect(setup.api.addPlan).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('已添加 Google AI（agy）')).toBeVisible()
  await waitFor(() => expect(screen.queryByTestId('plan-add-popover')).toBeNull())
  const addedCard = await waitFor(() => cardOf('Google AI（agy）'))
  expect(within(addedCard).getByRole('button', { name: '改价格' })).toBeVisible()
})

it('审核2-4 归到菜单下方空间不够时向上展开，菜单不裁在滚动区外', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/plan/plan.css'), 'utf8')
  expect(css).toMatch(/\.plan-assign-menu--up\s*\{[^}]*top:\s*auto/)
  expect(css).toMatch(/\.plan-assign-menu--up\s*\{[^}]*bottom:/)
  const unassigned = {
    unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' }],
    ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  makeApi({ unassigned })
  await visit()
  await screen.findByText('Antigravity · Google')
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  const originalOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  HTMLElement.prototype.getBoundingClientRect = function rect() {
    if (this.getAttribute?.('data-testid') === 'plan-content-scroll-container') return { top: 52, bottom: 448, left: 0, right: 500, width: 500, height: 396, x: 0, y: 52 }
    if (this.classList?.contains('plan-assign-anchor')) return { top: 430, bottom: 454, left: 400, right: 480, width: 80, height: 24, x: 400, y: 430 }
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 }
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return this.classList?.contains('plan-assign-menu') ? 180 : 0 },
  })
  try {
    const row = screen.getAllByTestId('plan-unassigned-row')[0]
    fireEvent.click(within(row).getByRole('button', { name: '归到…' }))
    const menu = screen.getByTestId('plan-assign-menu')
    expect(menu).toHaveClass('plan-assign-menu--up')
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect
    if (originalOffset) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffset)
  }
})

it('审核2-5 读不出 / 全缺价的往期也能点柱看那期并回到本期', async () => {
  const failed = [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }]
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: [
      makeCycle('2026-11-13', '2026-12-13', { price: 100, valueUSD: null, multiplier: null, failedSources: failed }),
      makeCycle('2026-12-13', '2027-01-13', { id: '2026-12-13:2027-01-13:0', price: 100, current: true, valueUSD: null, multiplier: null, failedSources: failed }),
    ] },
  })
  await visit()
  const card = cardOf('ChatGPT Pro')
  expect(within(card).getAllByTestId('plan-past-bar')).toHaveLength(2)
  fireEvent.click(within(card).getAllByTestId('plan-past-bar')[0])
  expect(within(card).getByText('11.13–12.13')).toBeVisible()
  expect(within(card).getByRole('button', { name: '回到本期' })).toBeVisible()
  fireEvent.click(within(card).getByRole('button', { name: '回到本期' }))
  expect(within(card).queryByRole('button', { name: '回到本期' })).toBeNull()
  cleanup()

  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-13:2027-01-13:0', start: '2026-12-13', end: '2027-01-13', price: 100 }] } },
    histories: { codex: [
      makeCycle('2026-11-13', '2026-12-13', { price: 100, valueUSD: null, multiplier: null, missingModels: ['GPT-6.3 Astra'] }),
      makeCycle('2026-12-13', '2027-01-13', { id: '2026-12-13:2027-01-13:0', price: 100, current: true, valueUSD: null, multiplier: null, missingModels: ['GPT-6.3 Astra'] }),
    ] },
  })
  await visit()
  const card2 = cardOf('ChatGPT Pro')
  expect(within(card2).getAllByTestId('plan-past-bar')).toHaveLength(2)
  fireEvent.click(within(card2).getAllByTestId('plan-past-bar')[0])
  expect(within(card2).getByText('11.13–12.13')).toBeVisible()
  expect(within(card2).getByRole('button', { name: '回到本期' })).toBeVisible()
  fireEvent.click(within(card2).getByRole('button', { name: '回到本期' }))
  expect(within(card2).queryByRole('button', { name: '回到本期' })).toBeNull()
})

it('审核2-6 没填订阅费且扣费日在上月：跨月合并用量，数据没回来时显示骨架不闪 0', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const [y, m] = today.split('-').map(Number)
  const currentMonth = `${y}-${String(m).padStart(2, '0')}`
  const prevDate = new Date(Date.UTC(y, m - 2, 1))
  const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`
  const prevDay = `${prevMonth}-26`
  const currDay = `${currentMonth}-10`
  const makeDay = () => ({
    status: 'ready',
    total: 1_000_000,
    sources: { claude: { total: 1_000_000, models: { 'Claude Opus 5.5': { input: 1_000_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 1_000_000 } } } },
  })
  const setup = makeApi({
    plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Code 订阅', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] }],
    ledgers: { claude: { version: 0, cycles: [], stopped: false } },
    histories: { claude: [] },
    metadata: { claude: { type: '未知', suggestedPrice: null, suggestedBillingDay: 25 } },
    today,
    calendar: { days: {} },
  })
  const pendingCalls = []
  setup.api.aggregateUsageCalendar.mockImplementation((params) => new Promise((resolve) => {
    pendingCalls.push({ params, resolve })
  }))
  render(<PlanManagementPage />)
  expect(await screen.findByText('还没填订阅费')).toBeVisible()
  const card = cardOf('Claude Code 订阅')
  expect(within(card).queryByText(/已用 0|约值 \$0/)).toBeNull()
  expect(card.querySelector('.plan-hero-hint .np-sk')).not.toBeNull()
  await waitFor(() => expect(pendingCalls.length).toBeGreaterThanOrEqual(2))
  expect(pendingCalls.map((call) => call.params.month).sort()).toEqual([prevMonth, currentMonth].sort())
  await act(async () => {
    for (const call of pendingCalls) {
      call.resolve({ success: true, data: { days: { [call.params.month === prevMonth ? prevDay : currDay]: makeDay() } } })
    }
  })
  expect(await within(card).findByText(/本期 11\.25 起已用 2M，按官方价约值 \$8/)).toBeVisible()
  vi.useRealTimers()
})

it('审核2-7 补价格保存后全页所有卡、本月用量和未归列表都重取', async () => {
  const unassigned = {
    unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 428, models: [], missingCount: 0, reason: 'no-plan' }],
    ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73,
  }
  const setup = makeApi({
    unassigned,
    calendar: { days: {} },
    histories: {
      claude: CLAUDE_HISTORY,
      codex: [makeCycle('2026-12-13', '2027-01-13', { price: 100, current: true, valueUSD: 450, multiplier: 4.5, breakevenDay: 2, missingModels: ['GPT-6.3 Astra'] })],
    },
  })
  await visit()
  await waitFor(() => expect(setup.api.queryUnassignedUsage).toHaveBeenCalled())
  await waitFor(() => expect(setup.api.aggregateUsageCalendar).toHaveBeenCalled())
  const historyCalls = () => ({
    claude: setup.api.planHistory.mock.calls.filter(([arg]) => arg.planId === 'claude').length,
    codex: setup.api.planHistory.mock.calls.filter(([arg]) => arg.planId === 'codex').length,
  })
  const historyBefore = historyCalls()
  const unassignedBefore = setup.api.queryUnassignedUsage.mock.calls.length
  const calendarBefore = setup.api.aggregateUsageCalendar.mock.calls.length
  const card = cardOf('ChatGPT Pro')
  fireEvent.click(within(card).getByRole('button', { name: '补价格' }))
  const pop = screen.getByTestId('plan-missing-price-popover')
  for (const [suffix, value] of [['输入价', '8'], ['输出价', '40'], ['缓存读价', '0.4'], ['缓存写价', '10']]) {
    fireEvent.change(within(pop).getByLabelText(`GPT-6.3 Astra ${suffix}`), { target: { value } })
  }
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  expect(await screen.findByText('价格已保存')).toBeVisible()
  await waitFor(() => {
    const after = historyCalls()
    expect(after.claude).toBeGreaterThan(historyBefore.claude)
    expect(after.codex).toBeGreaterThan(historyBefore.codex)
  })
  await waitFor(() => expect(setup.api.queryUnassignedUsage.mock.calls.length).toBeGreaterThan(unassignedBefore))
  await waitFor(() => expect(setup.api.aggregateUsageCalendar.mock.calls.length).toBeGreaterThan(calendarBefore))
})

it('审核2-8 添加订阅弹层每月一行只在下拉里显示币种，输入框不再带 $ / ¥ 前缀', async () => {
  makeApi()
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  const priceBox = pop.querySelector('.plan-price-input')
  expect(priceBox.querySelector('.plan-currency')).toBeNull()
  expect(priceBox.textContent).not.toMatch(/[$¥]/)
  expect(within(pop).getByLabelText('币种')).toHaveValue('USD')
})

it('审核2-9 重新添加归档的订阅：先 readPlan 拿真实 version 再 savePlan，不固定 expectedVersion 0', async () => {
  const setup = makeApi()
  const originalRead = setup.api.readPlan.getMockImplementation()
  setup.api.readPlan.mockImplementation(async (payload) => {
    if (payload.planId === 'p-google00000001') {
      return { success: true, data: { plan: { price: 20, billingDay: 6, autoRenew: false, version: 3, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: 20 }], stopped: false }, metadata: { type: '未知' }, today: '2026-12-20' } }
    }
    return originalRead(payload)
  })
  setup.api.queryPlan.mockImplementation(async (payload) => {
    if (payload.planId === 'p-google00000001') {
      return { success: true, data: { version: 3, cycleId: payload.cycleId, total: 40, models: [], exchangeRate: 6.73 } }
    }
    const plan = { price: 125, version: 1 }
    return { success: true, data: { version: plan.version, cycleId: payload.cycleId, total: payload.planId === 'claude' ? 1843 : 953, models: [], exchangeRate: 6.73 } }
  })
  setup.api.savePlan.mockImplementation(async (payload) => {
    if (payload.planId === 'p-google00000001') {
      if (payload.expectedVersion !== 3) return { success: false, error: 'PLAN_CONFLICT' }
      return { success: true, data: { plan: { version: 4, price: payload.price, billingDay: payload.billingDay, autoRenew: false, stopped: false, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: payload.price }] }, metadata: { type: '未知' }, today: '2026-12-20' } }
    }
    return { success: true, data: { plan: { version: 1, cycles: [], stopped: false }, metadata: { type: '未知' }, today: '2026-12-20' } }
  })
  await visit()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '20' } })
  fireEvent.change(within(pop).getByLabelText('扣费日'), { target: { value: '6' } })
  fireEvent.click(within(pop).getByRole('button', { name: '添加' }))
  await waitFor(() => expect(setup.api.savePlan).toHaveBeenCalled())
  const call = setup.api.savePlan.mock.calls.find(([arg]) => arg.planId === 'p-google00000001')?.[0]
  expect(call).toMatchObject({ planId: 'p-google00000001', expectedVersion: 3, price: 20, billingDay: 6 })
  expect(setup.api.readPlan.mock.calls.some(([arg]) => arg.planId === 'p-google00000001')).toBe(true)
  expect(await screen.findByText('已添加 Google AI（agy）')).toBeVisible()
})

it('复审-空态添加订阅第二步失败：从空态切到有卡时弹层不卸载，保留那家/填的数/红字与已建卡 id，重试只重试 savePlan', async () => {
  const setup = makeApi({ plans: [], ledgers: {}, histories: {}, metadata: {} })
  const originalSave = setup.api.savePlan.getMockImplementation()
  let attempts = 0
  setup.api.savePlan.mockImplementation(async (payload) => {
    if (payload.planId === 'p-claude00000001' && attempts++ === 0) return { success: false, error: 'EIO' }
    return originalSave(payload)
  })
  render(<PlanManagementPage />)
  expect(await screen.findByText('还没有订阅')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '添加订阅' }))
  const pop = screen.getByTestId('plan-add-popover')
  expect(within(pop).getByLabelText('哪家')).toHaveValue('claude')
  fireEvent.change(within(pop).getByLabelText('订阅费'), { target: { value: '19.99' } })
  fireEvent.change(within(pop).getByLabelText('扣费日'), { target: { value: '12' } })
  fireEvent.click(within(pop).getByRole('button', { name: '添加' }))
  expect(await screen.findByText('没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次')).toBeVisible()
  const stillOpen = screen.getByTestId('plan-add-popover')
  expect(within(stillOpen).getByLabelText('哪家')).toHaveValue('claude')
  expect(within(stillOpen).getByLabelText('订阅费')).toHaveValue('19.99')
  expect(within(stillOpen).getByLabelText('扣费日')).toHaveValue('12')
  expect(setup.api.addPlan).toHaveBeenCalledTimes(1)
  expect(screen.getAllByTestId('plan-card')).toHaveLength(1)
  fireEvent.click(within(stillOpen).getByRole('button', { name: '添加' }))
  await waitFor(() => expect(setup.api.savePlan).toHaveBeenCalledTimes(2))
  expect(setup.api.addPlan).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('已添加 Claude Code')).toBeVisible()
  await waitFor(() => expect(screen.queryByTestId('plan-add-popover')).toBeNull())
  const addedCard = await waitFor(() => cardOf('Claude Code'))
  expect(within(addedCard).getByRole('button', { name: '改价格' })).toBeVisible()
})

it('3.0.2 没填订阅费卡本期起点在本月：只取本月日历一次', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const currentMonth = today.slice(0, 7)
  const setup = makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [] },
    metadata: { codex: { type: '未知', suggestedPrice: null, suggestedBillingDay: 13 } },
    calendar: { today, days: {} },
  })
  render(<PlanManagementPage />)
  expect(await screen.findByText('还没填订阅费')).toBeVisible()
  await waitFor(() => expect(setup.api.aggregateUsageCalendar).toHaveBeenCalled())
  await act(async () => {})
  expect(setup.api.aggregateUsageCalendar).toHaveBeenCalledTimes(1)
  expect(setup.api.aggregateUsageCalendar.mock.calls[0][0]).toMatchObject({ month: currentMonth })
  vi.useRealTimers()
})

it('3.0.2 没填订阅费卡本期起点在上月：取本月和上月各一次', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const [y, m] = today.split('-').map(Number)
  const currentMonth = `${y}-${String(m).padStart(2, '0')}`
  const prevDate = new Date(Date.UTC(y, m - 2, 1))
  const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`
  const setup = makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [] },
    metadata: { codex: { type: '未知', suggestedPrice: null, suggestedBillingDay: 25 } },
    calendar: { today, days: {} },
  })
  render(<PlanManagementPage />)
  expect(await screen.findByText(/本期 11\.25 起已用 0/)).toBeVisible()
  await waitFor(() => expect(setup.api.aggregateUsageCalendar).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(setup.api.aggregateUsageCalendar).toHaveBeenCalledTimes(2)
  // 先取本月，确认本期起点在上月后再补取上月
  expect(setup.api.aggregateUsageCalendar.mock.calls.map(([params]) => params.month)).toEqual([currentMonth, prevMonth])
  vi.useRealTimers()
})

it('3.0.2 返工 1-7：一张付费卡一直统计中，没填订阅费卡照常取本月并显示用量', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const currentMonth = today.slice(0, 7)
  const calendar = {
    today,
    days: {
      [`${currentMonth}-10`]: {
        status: 'ready',
        total: 1_000_000,
        sources: { codex: { total: 1_000_000, models: { 'GPT-6.1 Sol': { input: 1_000_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 1_000_000 } } } },
      },
    },
  }
  const setup = makeApi({
    plans: [
      { id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
      { id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
    ],
    ledgers: { claude: { price: 125, billingDay: 6, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-12-06:2027-01-06:0', start: '2026-12-06', end: '2027-01-06', price: 125 }] }, codex: { version: 0, cycles: [], stopped: false } },
    metadata: { claude: { type: 'Max', suggestedPrice: null, suggestedBillingDay: 6 }, codex: { type: '未知', suggestedPrice: null, suggestedBillingDay: null } },
    histories: { claude: CLAUDE_HISTORY, codex: [] },
    calendar,
  })
  const originalQuery = setup.api.queryPlan.getMockImplementation()
  setup.api.queryPlan.mockImplementation((payload) => (
    payload.planId === 'claude' ? new Promise(() => {}) : originalQuery(payload)
  ))
  render(<PlanManagementPage />)
  await screen.findByText('我的订阅')
  const codex = cardOf('ChatGPT Pro')
  expect(await within(codex).findByText(/本月 12\.01 起已用 1M，按官方价约值 \$2/)).toBeVisible()
  expect(within(codex).getByText('还没填订阅费')).toBeVisible()
  expect(codex.querySelector('.plan-month-sk')).toBeNull()
  await waitFor(() => expect(setup.api.aggregateUsageCalendar).toHaveBeenCalled())
  await act(async () => {})
  expect(setup.api.aggregateUsageCalendar.mock.calls.map(([params]) => params.month)).toEqual([currentMonth])
  expect(cardOf('Claude Max')).toHaveClass('plan-sk')
  vi.useRealTimers()
})

it('3.0.2 返工2 1-5②：上月读失败不拖累只需本月的卡，Codex 照常 1M→2M，Claude 显示读不出', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const currentMonth = today.slice(0, 7)
  const [y, m] = today.split('-').map(Number)
  const prevDate = new Date(Date.UTC(y, m - 2, 1))
  const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`
  const makeDay = (n) => {
    const tokens = { input: 1_000_000 * n, output: 0, cacheRead: 0, cacheCreate: 0, total: 1_000_000 * n }
    return {
      status: 'ready',
      total: 1_000_000 * n,
      failedSources: [],
      sources: {
        claude: { total: 1_000_000 * n, models: { 'Claude Opus 5.5': tokens } },
        codex: { total: 1_000_000 * n, models: { 'GPT-6.1 Sol': tokens } },
      },
    }
  }
  const setup = makeApi({
    plans: [
      { id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
      { id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
    ],
    ledgers: { claude: { version: 0, cycles: [], stopped: false }, codex: { version: 0, cycles: [], stopped: false } },
    metadata: { claude: { type: '未知', suggestedPrice: null, suggestedBillingDay: 25 }, codex: { type: '未知', suggestedPrice: null, suggestedBillingDay: null } },
    histories: { claude: [], codex: [] },
    calendar: { today, days: {} },
  })
  let version = 1
  setup.api.aggregateUsageCalendar.mockImplementation(async (params) => {
    if (params.month === prevMonth) return { success: false, error: 'FAIL' }
    return { success: true, data: { today, days: { [`${currentMonth}-14`]: makeDay(version) } } }
  })
  render(<PlanManagementPage />)
  await screen.findByText('我的订阅')
  const codex = cardOf('ChatGPT Pro')
  expect(await within(codex).findByText(/本月 12\.01 起已用 1M/)).toBeVisible()
  const claude = cardOf('Claude Max')
  await waitFor(() => expect(within(claude).getByText('读不出')).toHaveClass('np-tag--red'))
  expect(within(claude).getByRole('button', { name: '重试' })).toBeVisible()
  expect(within(claude).queryByText(/已用 0|约值 \$0/)).toBeNull()
  expect(within(codex).queryByText('读不出')).toBeNull()
  await act(async () => {
    version = 2
    setup.api.emitStats({ revision: 2 })
  })
  expect(await within(codex).findByText(/本月 12\.01 起已用 2M/)).toBeVisible()
  expect(within(claude).getByText('读不出')).toBeVisible()
  vi.useRealTimers()
})

it('3.0.2 返工2 1-5①：日历 ready 但相关来源失败了，Codex 卡显示读不出不是 0', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const currentMonth = today.slice(0, 7)
  const tokens = { input: 1_000_000, output: 0, cacheRead: 0, cacheCreate: 0, total: 1_000_000 }
  const calendar = {
    today,
    days: {
      [`${currentMonth}-14`]: {
        status: 'ready',
        total: 1_000_000,
        sources: { codex: { total: 1_000_000, models: { 'GPT-6.1 Sol': tokens } } },
        failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }],
      },
    },
  }
  makeApi({
    plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }],
    ledgers: { codex: { version: 0, cycles: [], stopped: false } },
    histories: { codex: [] },
    metadata: { codex: { type: '未知', suggestedPrice: null, suggestedBillingDay: 13 } },
    calendar,
  })
  render(<PlanManagementPage />)
  await screen.findByText('我的订阅')
  const card = cardOf('ChatGPT Pro')
  expect(await within(card).findByText('读不出')).toHaveClass('np-tag--red')
  expect(within(card).getByText(/Codex 的记录读不出/)).toBeVisible()
  expect(within(card).getByRole('button', { name: '重试' })).toBeVisible()
  expect(within(card).queryByText(/已用 0|约值 \$0/)).toBeNull()
  vi.useRealTimers()
})
