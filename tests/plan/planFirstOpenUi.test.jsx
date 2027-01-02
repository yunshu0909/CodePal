/** 第一次打开订阅页：本期倍数先出，往期写明在算哪期、还剩几期。 @module tests/plan/planFirstOpenUi */
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import PlanManagementPage from '../../src/pages/PlanManagementPage'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

const cycle = (start, end, extra = {}) => ({
  id: `${start}:${end}:0`, start, end, price: 100, currency: 'USD', estimated: false, current: false,
  valueUSD: 500, multiplier: 5, breakevenDay: 3, missingModels: [], failedSources: [], exchangeRate: 6.73, ...extra,
})
const computing = { pending: true, valueUSD: null, multiplier: null, breakevenDay: null }
const PAST = [['2026-09-13', '2026-10-13'], ['2026-10-13', '2026-11-13'], ['2026-11-13', '2026-12-13']]
const NOW = ['2026-12-13', '2027-01-13']

/** @param {() => Array<object>} historyOf 每次问往期给什么 @param {() => boolean} [searchingOf] 是不是还在找最早那天 */
function openPage(historyOf, searchingOf = () => false) {
  const changed = []
  const plan = { price: 100, billingDay: 13, autoRenew: true, version: 1, stopped: false, cycles: [{ id: `${NOW[0]}:${NOW[1]}:0`, start: NOW[0], end: NOW[1], price: 100 }] }
  const api = {
    listPlanCatalog: vi.fn(async () => ({ success: true, data: { plans: [{ id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] }], templates: [] } })),
    readPlan: vi.fn(async () => ({ success: true, data: { plan, today: '2026-12-20', metadata: { type: 'Pro' } } })),
    queryPlan: vi.fn(async ({ cycleId }) => ({ success: true, data: { version: 1, cycleId, total: 950, models: [], missingCount: 0, exchangeRate: 6.73 } })),
    planHistory: vi.fn(async ({ planId }) => ({ success: true, data: { planId, cycles: historyOf(), ...(searchingOf() && { searching: true }) } })),
    queryUnassignedUsage: vi.fn(async () => ({ success: true, data: { unassigned: [], ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 6.73 } })),
    aggregateUsageCalendar: vi.fn(async () => ({ success: true, data: { days: {} } })),
    onUsageStatisticsChanged: (callback) => { changed.push(callback); return () => changed.splice(changed.indexOf(callback), 1) },
  }
  window.electronAPI = api
  return { api, notify: (event) => act(async () => { for (const callback of [...changed]) callback(event) }) }
}
const callsOf = (api) => Object.fromEntries(['readPlan', 'queryPlan', 'planHistory', 'queryUnassignedUsage', 'aggregateUsageCalendar'].map((name) => [name, api[name].mock.calls.length]))

it('往期还没算完：本期倍数照出，下面写正在算哪期、还剩几期；补好一段只重取往期；都补完那句话就收起', async () => {
  let ready = 0
  const historyOf = () => [
    ...PAST.map(([start, end], index) => cycle(start, end, PAST.length - index <= ready ? {} : computing)),
    cycle(NOW[0], NOW[1], { current: true, valueUSD: 950, multiplier: 9.5 }),
  ]
  const { api, notify } = openPage(historyOf)
  render(<PlanManagementPage />)
  const card = await screen.findByTestId('plan-card')
  expect(await within(card).findByText('9.5×', { selector: '.plan-hero' })).toBeVisible()
  expect(within(card).getAllByTestId('plan-past-bar').map((bar) => bar.querySelector('.plan-pv').textContent)).toEqual(['…', '…', '…', '9.5×'])
  expect(within(card).getByText('往期还在统计：正在算 11.13–12.13，还剩 3 期')).toBeVisible()

  const before = callsOf(api)
  ready = 1
  await notify({ kind: 'history', revision: 2 })
  expect(callsOf(api)).toEqual({ ...before, planHistory: before.planHistory + 1 })
  expect(within(card).getByText('往期还在统计：正在算 10.13–11.13，还剩 2 期')).toBeVisible()

  ready = 3
  await notify({ revision: 3 })
  expect(within(card).queryByText(/往期还在统计/)).toBeNull()
  expect(within(card).getAllByTestId('plan-past-bar').map((bar) => bar.querySelector('.plan-pv').textContent)).toEqual(['5.0×', '5.0×', '5.0×', '9.5×'])
  // 真的变了：本期和未归也都重取
  expect(api.queryPlan.mock.calls.length).toBeGreaterThan(before.queryPlan)
  expect(api.queryUnassignedUsage.mock.calls.length).toBeGreaterThan(before.queryUnassignedUsage)
})

it('还没找到最早用到哪天，往期一根都列不出来：先写「往期还在统计」；找完真没有往期就收起', async () => {
  let searching = true
  const { notify } = openPage(() => [cycle(NOW[0], NOW[1], { current: true })], () => searching)
  render(<PlanManagementPage />)
  const card = await screen.findByTestId('plan-card')
  expect(await within(card).findByText('5.0×', { selector: '.plan-hero' })).toBeVisible()
  expect(within(card).getByTestId('plan-past-pending')).toHaveTextContent(/^往期还在统计$/)
  searching = false
  await notify({ revision: 2 })
  expect(within(card).queryByTestId('plan-past-pending')).toBeNull()
  cleanup()
  // 往期已经列出来了：重开时再找一遍最早日，不在旁边多写一句
  openPage(() => [cycle(PAST[2][0], PAST[2][1]), cycle(NOW[0], NOW[1], { current: true })], () => true)
  render(<PlanManagementPage />)
  const again = await screen.findByTestId('plan-card')
  expect(await within(again).findAllByTestId('plan-past-bar')).toHaveLength(2)
  expect(within(again).queryByTestId('plan-past-pending')).toBeNull()
})

it('本期还没算好：灰块下面写明在统计这期用量', async () => {
  const { api } = openPage(() => [])
  api.queryPlan.mockImplementation(() => new Promise(() => {}))
  api.planHistory.mockImplementation(() => new Promise(() => {}))
  render(<PlanManagementPage />)
  const card = await screen.findByTestId('plan-card')
  expect(await within(card).findByText('正在统计这期用量')).toBeVisible()
})

it('重开时账本还没读到：不写「没填订阅费」、不出「填订阅费」；读到了照实显示，真没填过的才写', async () => {
  for (const [filled, tag, button] of [[true, /还剩/, '改价格'], [false, '没填订阅费', '填订阅费']]) {
    const { api } = openPage(() => (filled ? [cycle(NOW[0], NOW[1], { current: true })] : []))
    const read = await api.readPlan()
    const data = filled ? read : { success: true, data: { ...read.data, plan: { version: 0, stopped: false, cycles: [] } } }
    let arrive
    api.readPlan.mockImplementation(() => new Promise((resolve) => { arrive = () => resolve(data) }))
    render(<PlanManagementPage />)
    const card = await screen.findByTestId('plan-card')
    expect(within(card).getByText('正在统计这期用量')).toBeVisible()
    expect(within(card).queryByRole('button', { name: /填订阅费|改价格/ })).toBeNull()
    for (const text of within(card).queryAllByText(/没填订阅费/)) expect(text).not.toBeVisible()
    await act(async () => arrive())
    expect(await within(card).findByRole('button', { name: button })).toBeVisible()
    expect(within(card).getByTestId('plan-card-tag')).toHaveTextContent(tag)
    expect(within(card).getByTestId('plan-card-tag')).toBeVisible()
    cleanup()
  }
})
