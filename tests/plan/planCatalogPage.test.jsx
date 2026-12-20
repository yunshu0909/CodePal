/** 订阅管理页：按清单出卡、清单接口降级、未归用量读取失败提示。 @module tests/planCatalogPage */
import React from 'react'
import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, within } from '@testing-library/react'
import PlanManagementPage from '../../src/pages/PlanManagementPage'

afterEach(() => {
  cleanup()
  delete window.electronAPI
  delete window.__testApi
})

const TEMPLATES = [
  { id: 'claude', name: 'Claude Code', region: 'global', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
  { id: 'google', name: 'Google AI（agy）', region: 'global', currency: 'USD', routes: [{ source: 'agy' }] },
]

function api(overrides = {}) {
  const plans = [
    { id: 'claude', templateId: 'claude', name: 'Claude Max', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
    { id: 'codex', templateId: 'codex', name: 'ChatGPT Pro', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
  ]
  window.electronAPI = {
    listPlanCatalog: vi.fn(async () => ({ success: true, data: { schemaVersion: 1, plans, templates: TEMPLATES } })),
    readPlan: vi.fn(async ({ planId }) => ({
      success: true,
      data: {
        plan: { price: 20, billingDay: 20, autoRenew: true, version: 1, stopped: false, cycles: [{ id: '2026-08-20:2026-09-20:0', start: '2026-08-20', end: '2026-09-20', price: 20 }] },
        metadata: { type: 'Pro', suggestedPrice: null, suggestedBillingDay: null },
        today: '2026-09-16',
        planId,
      },
    })),
    queryPlan: vi.fn(async ({ cycleId }) => ({ success: true, data: { version: 1, cycleId, total: 40, models: [], exchangeRate: 7 } })),
    planHistory: vi.fn(async ({ planId }) => ({
      success: true,
      data: {
        planId,
        cycles: [{ id: '2026-08-20:2026-09-20:0', start: '2026-08-20', end: '2026-09-20', price: 20, currency: 'USD', current: true, valueUSD: 40, multiplier: 2, breakevenDay: 1, missingModels: [], failedSources: [] }],
      },
    })),
    queryUnassignedUsage: vi.fn(async () => ({ success: true, data: { unassigned: [], ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 7 } })),
    ...overrides,
  }
  return window.electronAPI
}

it('按清单出卡、显示「我的订阅」数量和「添加订阅」按钮', async () => {
  api()
  render(<PlanManagementPage />)
  expect(await screen.findByText('我的订阅')).toBeVisible()
  expect(screen.getByText('2 个')).toBeVisible()
  expect(screen.getByRole('button', { name: '添加订阅' })).not.toBeDisabled()
  await waitFor(() => expect(screen.getAllByTestId('plan-card')).toHaveLength(2))
  expect(screen.getAllByTestId('plan-card')[0]).toHaveAttribute('data-plan-id', 'claude')
  expect(within(screen.getAllByTestId('plan-card')[1]).getByText('ChatGPT Pro')).toBeVisible()
})

it('清单接口失败或旧主进程没有清单接口：按升级前的两张卡显示', async () => {
  api({ listPlanCatalog: vi.fn(async () => ({ success: false, error: 'X' })) })
  render(<PlanManagementPage />)
  await waitFor(() => expect(screen.getAllByTestId('plan-card')).toHaveLength(2))
  expect(screen.getByText('Claude Code')).toBeVisible()
  expect(screen.getByText('Codex')).toBeVisible()
  expect(screen.getByRole('button', { name: '添加订阅' })).toBeDisabled()
  cleanup()
  delete window.electronAPI
  window.electronAPI = {
    readPlan: vi.fn(async () => ({ success: true, data: { plan: { version: 0, cycles: [], stopped: false }, metadata: { type: '未知' }, today: '2026-09-16' } })),
  }
  render(<PlanManagementPage />)
  expect(screen.getAllByTestId('plan-card')).toHaveLength(2)
  expect(screen.getByText('Claude Code')).toBeVisible()
})

it('没算进订阅的用量读取失败：表单卡内提示失败，稍后统计变化会重试', async () => {
  let listener
  api({
    onUsageStatisticsChanged: vi.fn((cb) => { listener = cb; return () => {} }),
    queryUnassignedUsage: vi.fn(async () => ({ success: false })),
  })
  render(<PlanManagementPage />)
  expect(await screen.findByText('读取失败，稍后会自动再试')).toBeVisible()
  expect(screen.getByTestId('plan-unassigned-card')).toBeVisible()
  window.electronAPI.queryUnassignedUsage.mockResolvedValue({ success: true, data: { unassigned: [], ambiguous: [], failedSources: [], legacyDays: 0, pending: false, exchangeRate: 7 } })
  listener?.({ revision: 2 })
  await waitFor(() => expect(screen.queryByText('读取失败，稍后会自动再试')).toBeNull())
  expect(screen.queryByTestId('plan-unassigned-section')).toBeNull()
})
