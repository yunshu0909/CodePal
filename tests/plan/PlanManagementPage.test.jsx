/** 订阅管理页：旧主进程兜底、到期 / 已停动作、长名字截断。 @module tests/PlanManagementPage */
import React from 'react'
import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import PlanManagementPage from '../../src/pages/PlanManagementPage'
import { formatMultiplier } from '../../src/pages/plan/planPresentation'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

const cycle = (start = '2026-08-20', end = '2026-09-20', price = 20) => ({ id: `${start}:${end}:0`, start, end, price })
const ledgerPlan = (extra = {}) => ({ price: 20, billingDay: 20, autoRenew: false, version: 1, stopped: false, cycles: [cycle()], ...extra })

function basicApi({ plan = ledgerPlan(), today = '2026-09-16', total = 40, onAct = null } = {}) {
  window.electronAPI = {
    readPlan: vi.fn(async ({ planId }) => ({
      success: true,
      data: { plan: planId === 'claude' ? structuredClone(plan) : { version: 0, cycles: [], stopped: false }, metadata: { type: 'Pro' }, today },
    })),
    queryPlan: vi.fn(async ({ planId, cycleId }) => ({
      success: true,
      data: { version: planId === 'claude' ? plan.version : 0, cycleId, total: planId === 'claude' ? total : 0, models: [] },
    })),
    actPlan: vi.fn(async (payload) => {
      if (onAct) return onAct(payload)
      const next = structuredClone(plan)
      if (payload.action === 'renew') {
        next.cycles.push(cycle(plan.cycles.at(-1).end, '2026-10-20'))
        next.version += 1
      } else if (payload.action === 'stop') {
        next.stopped = true
        next.version += 1
      } else if (payload.action === 'restart') {
        next.stopped = false
        next.billingDay = 20
        next.cycles.push(cycle(today, '2026-10-20'))
        next.version += 1
      }
      return { success: true, data: { plan: next, metadata: { type: 'Pro' }, today } }
    }),
  }
  return window.electronAPI
}

it('旧主进程没有 planHistory：用 queryPlan 的本期用量和账本价格兜底显示', async () => {
  basicApi({ total: 40 })
  render(<PlanManagementPage />)
  const card = (await screen.findAllByTestId('plan-card'))[0]
  await waitFor(() => expect(card.querySelector('.plan-hero').textContent).toBe(formatMultiplier(40 / 20)))
  expect(within(card).getByText('按官方价约值 $40 / 订阅费 $20')).toBeVisible()
})

it('到期没勾自动续费：显示续了一期 / 不续了，点了走 actPlan', async () => {
  const api = basicApi({ today: '2026-09-21', total: 12 })
  render(<PlanManagementPage />)
  const card = (await screen.findAllByTestId('plan-card'))[0]
  await waitFor(() => expect(within(card).getByRole('button', { name: '续了一期' })).toBeVisible())
  expect(within(card).getByText('已到期 · 待确认')).toBeVisible()
  expect(within(card).getByText('这期续了吗？')).toBeVisible()
  fireEvent.click(within(card).getByRole('button', { name: '续了一期' }))
  await waitFor(() => expect(api.actPlan).toHaveBeenCalledWith(expect.objectContaining({ planId: 'claude', action: 'renew' })))
})

it('已停的卡：显示重新开始，点了走 actPlan(restart)', async () => {
  const api = basicApi({ plan: ledgerPlan({ stopped: true }), today: '2026-10-05' })
  render(<PlanManagementPage />)
  const card = (await screen.findAllByTestId('plan-card'))[0]
  await waitFor(() => expect(within(card).getByRole('button', { name: '重新开始，从今天起算' })).toBeVisible())
  expect(within(card).getByText('已停')).toBeVisible()
  fireEvent.click(within(card).getByRole('button', { name: '重新开始，从今天起算' }))
  await waitFor(() => expect(api.actPlan).toHaveBeenCalledWith(expect.objectContaining({ planId: 'claude', action: 'restart' })))
})

it('长名字单行截断并保留 title 全名，不撑破卡片', async () => {
  const longName = '智谱 GLM Coding Plan Max（年付 · 国际版 · 团队共享席位）'
  window.electronAPI = {
    listPlanCatalog: vi.fn(async () => ({
      success: true,
      data: {
        schemaVersion: 1,
        plans: [{ id: 'p-zhipu00000001', templateId: 'zhipu', name: longName, currency: 'CNY', routes: [{ provider: 'zhipu' }] }],
        templates: [],
      },
    })),
    readPlan: vi.fn(async () => ({
      success: true,
      data: { plan: ledgerPlan({ price: 2.6, billingDay: 1, cycles: [cycle('2026-12-01', '2027-01-01', 2.6)] }), metadata: { type: '未知' }, today: '2026-12-20' },
    })),
    planHistory: vi.fn(async () => ({ success: true, data: { planId: 'p-zhipu00000001', cycles: [cycle('2026-12-01', '2027-01-01', 2.6)] } })),
    queryPlan: vi.fn(async ({ cycleId }) => ({ success: true, data: { version: 1, cycleId, total: 3000, models: [] } })),
  }
  render(<PlanManagementPage />)
  const name = await screen.findByTitle(longName)
  expect(name).toHaveClass('plan-name')
  expect(name).toHaveTextContent(longName)
  const card = screen.getByTestId('plan-card')
  await waitFor(() => expect(card.querySelector('.plan-hero')).not.toBeNull())
  expect(card.querySelector('.plan-hero')).toBeVisible()
})
