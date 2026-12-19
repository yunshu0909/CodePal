/** 3.0.0 订阅页：按清单出卡、人民币套餐、添加套餐、渠道弹层、未归套餐归到某卡。 @module tests/plan/planCatalogPage */
import React from 'react'
import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import PlanManagementPage from '../../src/pages/PlanManagementPage'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

const cycle = { id: '2026-12-01', start: '2026-12-01', end: '2027-01-01', price: 100 }
const plans = [
  { id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
  { id: 'p-zhipu00000001', templateId: 'zhipu', name: '智谱 GLM Coding Plan', currency: 'CNY', routes: [{ provider: 'zhipu' }] },
]
const templates = [
  { id: 'kimi', name: 'Kimi Code 会员', region: 'cn', currency: 'CNY', routes: [{ provider: 'moonshot' }] },
  { id: 'google', name: 'Google AI（agy）', region: 'global', currency: 'USD', routes: [{ source: 'agy' }] },
]

function api(overrides = {}) {
  let catalog = { schemaVersion: 1, plans: structuredClone(plans) }
  window.electronAPI = {
    listPlanCatalog: vi.fn(async () => ({ success: true, data: { ...catalog, templates } })),
    getPlanKeyHints: vi.fn(async () => ({ success: true, data: [{ harness: 'zcode', provider: 'zhipu', tail: 'ab12' }] })),
    readPlan: vi.fn(async ({ planId }) => ({ success: true, data: { plan: { price: 100, billingDay: 1, autoRenew: true, version: 1, stopped: false, cycles: [cycle] }, metadata: { type: '未知' }, today: '2026-12-19', planId } })),
    queryPlan: vi.fn(async ({ planId, cycleId }) => ({ success: true, data: { total: planId === 'claude' ? 150 : 20, models: [{ name: 'GLM-5.3', key: 'glm-5-3', cost: 20 }], version: 1, cycleId, exchangeRate: 7 } })),
    queryUnassignedUsage: vi.fn(async () => ({ success: true, data: { unassigned: [{ channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 1.2345, models: [{ name: 'Gemini Helium' }], missingCount: 0 }], ambiguous: [{ channel: 'codepal:zhipu', source: 'codepal', provider: 'zhipu', tokens: 500_000, total: 0.5, models: [], missingCount: 0 }], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 7 } })),
    addPlan: vi.fn(async ({ templateId }) => {
      catalog = { ...catalog, plans: [...catalog.plans, { id: 'p-new0000000001', templateId, name: templates.find((t) => t.id === templateId).name, currency: 'CNY', routes: [{ provider: 'moonshot' }] }] }
      return { success: true, data: catalog }
    }),
    updatePlan: vi.fn(async ({ planId, ...patch }) => {
      catalog = { ...catalog, plans: catalog.plans.map((p) => (p.id === planId ? { ...p, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } : p)) }
      return { success: true, data: catalog }
    }),
    removePlan: vi.fn(async () => ({ success: true, data: catalog })),
    assignChannel: vi.fn(async ({ planId, source, provider }) => {
      catalog = { ...catalog, plans: catalog.plans.map((p) => ({ ...p, routes: [...p.routes.filter((r) => !(r.pinned && r.source === source && r.provider === provider)), ...(p.id === planId ? [{ pinned: true, source, provider }] : [])] })) }
      return { success: true, data: catalog }
    }),
    ...overrides,
  }
  return window.electronAPI
}

it('按清单出卡；人民币套餐的订阅费和等价 API 都按人民币显示（等价 API 按汇率换算）', async () => {
  api()
  render(<PlanManagementPage />)
  const cards = await screen.findAllByTestId('plan-card')
  expect(cards).toHaveLength(2)
  const zhipu = cards[1]
  expect(within(zhipu).getByText('智谱 GLM Coding Plan')).toBeVisible()
  // 等价 API 和唯一的模型行都是 20 美元 × 汇率 7
  await waitFor(() => expect(within(zhipu).getAllByText('¥140')).toHaveLength(2))
  expect(within(zhipu).getByText('¥100')).toBeVisible()
  expect(within(zhipu).getByText('1.4×')).toBeVisible()
  expect(within(cards[0]).getByText('$150')).toBeVisible()
  expect(within(zhipu).getByTestId('plan-channels')).toHaveTextContent('任意工具 · 智谱')
})

it('添加套餐：从模板选一个，卡片多一张', async () => {
  const electron = api()
  render(<PlanManagementPage />)
  await screen.findAllByTestId('plan-card')
  fireEvent.click(screen.getByRole('button', { name: '添加套餐' }))
  fireEvent.click(within(screen.getByTestId('plan-add-menu')).getByText('Kimi Code 会员'))
  await waitFor(() => expect(screen.getAllByTestId('plan-card')).toHaveLength(3))
  expect(electron.addPlan).toHaveBeenCalledWith({ templateId: 'kimi' })
})

it('渠道弹层显示当前 key 尾号，改了保存时只送合法规则', async () => {
  const electron = api()
  render(<PlanManagementPage />)
  const cards = await screen.findAllByTestId('plan-card')
  fireEvent.click(within(cards[1]).getByRole('button', { name: '智谱 GLM Coding Plan 的渠道' }))
  const pop = screen.getByTestId('plan-channel-popover')
  expect(within(pop).getByText('key …ab12')).toBeVisible()
  fireEvent.click(within(pop).getByText('+ 加一条渠道'))
  fireEvent.change(within(pop).getByLabelText('第 2 条的工具'), { target: { value: 'codepal' } })
  fireEvent.change(within(pop).getByLabelText('第 2 条的供应商'), { target: { value: 'Zhipu' } })
  fireEvent.click(within(pop).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(electron.updatePlan).toHaveBeenCalled())
  expect(electron.updatePlan.mock.calls[0][0]).toEqual({ planId: 'p-zhipu00000001', name: '智谱 GLM Coding Plan', currency: 'CNY', routes: [{ provider: 'zhipu' }, { source: 'codepal', provider: 'zhipu' }] })
})

it('未归套餐卡按渠道列出，小额保留两位小数；选「归到」给那张卡加这条渠道', async () => {
  const electron = api()
  render(<PlanManagementPage />)
  const card = await screen.findByTestId('plan-unassigned-card')
  await within(card).findByText('agy · Google')
  expect(within(card).getByText('$1.23')).toBeVisible()
  expect(within(card).getByText('CodePal 后台调用 · 智谱')).toBeVisible()
  expect(within(card).getByText('待确认')).toBeVisible()
  fireEvent.change(within(card).getByLabelText('把 agy · Google 归到'), { target: { value: 'claude' } })
  await waitFor(() => expect(electron.assignChannel).toHaveBeenCalled())
  expect(electron.assignChannel.mock.calls[0][0]).toEqual({ planId: 'claude', source: 'agy', provider: 'google' })
  await waitFor(() => expect(screen.getAllByTestId('plan-channels')[0]).toHaveTextContent('agy · Google · 指定'))
})

it('连着把两条渠道归到同一张卡：两条都留下，不互相覆盖（Helium 1-4）', async () => {
  const electron = api()
  electron.queryUnassignedUsage = vi.fn(async () => ({ success: true, data: { unassigned: [
    { channel: 'agy:google', source: 'agy', provider: 'google', tokens: 3_000_000, total: 1, models: [], missingCount: 0 },
    { channel: 'dsh:deepseek', source: 'dsh', provider: 'deepseek', tokens: 2_000_000, total: 1, models: [], missingCount: 0 },
  ], ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 7 } }))
  render(<PlanManagementPage />)
  const card = await screen.findByTestId('plan-unassigned-card')
  await within(card).findByText('dsh · DeepSeek')
  fireEvent.change(within(card).getByLabelText('把 agy · Google 归到'), { target: { value: 'claude' } })
  fireEvent.change(within(card).getByLabelText('把 dsh · DeepSeek 归到'), { target: { value: 'claude' } })
  await waitFor(() => expect(electron.assignChannel).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.getAllByTestId('plan-channels')[0]).toHaveTextContent('agy · Google · 指定，dsh · DeepSeek · 指定'))
})

it('移走套餐：确认后对话框关上（Helium 1-2）', async () => {
  const electron = api()
  render(<PlanManagementPage />)
  const cards = await screen.findAllByTestId('plan-card')
  fireEvent.click(within(cards[1]).getByRole('button', { name: '智谱 GLM Coding Plan 的渠道' }))
  fireEvent.click(within(screen.getByTestId('plan-channel-popover')).getByText('从列表移走'))
  fireEvent.click(await screen.findByRole('button', { name: '移走' }))
  await waitFor(() => expect(electron.removePlan).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.queryByRole('button', { name: '移走' })).toBeNull())
})
