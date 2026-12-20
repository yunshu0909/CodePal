/**
 * 订阅设置连着改、切回后改、写入被拒、停在页里读到新版本（#100 带进来的订阅问题）。
 * 页面接的是真实账本服务和 IPC 校验（内存里的假存储，不读写磁盘），按版本号、周期把关和主进程一样；
 * 「保存还没回来」用挡住存储写入来模拟，「别处改过」直接改内存账本、版本号 +1。用量查询是假的。
 *
 * @module tests/plan/planSettingsQueue
 */

import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRequire } from 'node:module'
import { formatMultiplier } from '../../src/pages/plan/planPresentation'

vi.mock('../../src/components/Toast', () => {
  const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }
  return { toast, default: () => null, notifyToast: vi.fn(), resetToastForTests: vi.fn() }
})

const require = createRequire(import.meta.url)
const { createPlanStoreService } = require('../../electron/services/plan/planStoreService')
const { registerPlanHandlers } = require('../../electron/ipc/registerPlanHandlers')
const { notifyToast } = await import('../../src/components/Toast')
const { default: PlanManagementPage } = await import('../../src/pages/PlanManagementPage')

const SAVE_FAILED = { message: '保存失败', type: 'error' }
const ACTION_FAILED = { message: 'Claude Code 订阅更新失败', type: 'error' }
const CYCLE = { id: '2026-08-20', start: '2026-08-20', end: '2026-09-20', price: 20 }
const PLAN = { price: 20, billingDay: 20, autoRenew: false, version: 1, stopped: false, cycles: [CYCLE] }
const UNSET = { cycles: [], version: 0, stopped: false }

const deferred = () => {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

/** 真实账本服务 + IPC 校验接成 window.electronAPI；gates 里排着的 deferred 依次挡住存储写入（模拟那一笔还在保存） */
function ledgerApi({ plan = PLAN, now = '2026-09-16T04:00:00Z', metadata = { type: 'Pro', suggestedPrice: null, suggestedBillingDay: null } } = {}) {
  const data = { planLedgerV1: { schemaVersion: 1, plans: { claude: structuredClone(plan), codex: structuredClone(UNSET) } } }
  const a = { gates: [], total: 751, metadata, statsListeners: [] }
  const store = {
    get: (k) => structuredClone(data[k]),
    set: async (k, v) => { if (a.gates.length) await a.gates.shift().promise; data[k] = structuredClone(v) },
  }
  const service = createPlanStoreService({ store, nowFn: () => new Date(now), metadataFn: async () => a.metadata })
  const handlers = {}
  registerPlanHandlers({ ipcMain: { handle: (channel, fn) => { handlers[channel] = fn } }, service })
  const call = (channel) => (payload) => handlers[channel](null, payload)
  Object.assign(a, {
    ledger: () => data.planLedgerV1.plans.claude,
    /** 别处改了账本（另一个窗口 / 自动续费），页面不知道 */
    elsewhere: (fields) => { const p = data.planLedgerV1.plans.claude; Object.assign(p, fields); p.version += 1 },
    readPlan: vi.fn(call('plan-read')),
    savePlan: vi.fn(call('plan-save')),
    actPlan: vi.fn(call('plan-action')),
    queryPlan: vi.fn(async ({ planId, cycleId }) => ({ success: true, data: { version: data.planLedgerV1.plans[planId].version, cycleId, total: a.total, models: [] } })),
    onUsageStatisticsChanged: vi.fn((cb) => {
      a.statsListeners.push(cb)
      return () => { const i = a.statsListeners.indexOf(cb); if (i >= 0) a.statsListeners.splice(i, 1) }
    }),
    emitStats: (payload = { revision: 2 }) => { a.statsListeners.forEach((cb) => cb(payload)) },
  })
  window.electronAPI = a
  return a
}

const claudeCard = () => screen.getAllByTestId('plan-card')[0]
const multiplier = () => claudeCard().querySelector('.plan-hero').textContent
const openSettings = () => fireEvent.click(within(claudeCard()).getByRole('button', { name: /改价格|填订阅费/ }))
const typePrice = (value) => {
  const input = screen.getByLabelText('订阅费')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

/** 进页并等两张卡读完 */
async function visit() {
  const view = render(<PlanManagementPage />)
  await waitFor(() => expect(window.electronAPI.readPlan).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(document.querySelector('.plan-sk')).toBeNull())
  await act(async () => {})
  return view
}

/** 盯住每一次 DOM 变化，记下有没有出过灰块 */
function watchSkeleton() {
  const seen = []
  const observer = new MutationObserver(() => { if (document.querySelector('.plan-sk')) seen.push(multiplier()) })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
  return { seen, stop: () => observer.disconnect() }
}

afterEach(() => {
  cleanup()
  delete window.electronAPI
  vi.clearAllMocks()
})

describe('写入排队', () => {
  it('到期的卡：改订阅费还在存时连点两次「续了一期」，只续一期，不弹失败', async () => {
    const a = ledgerApi({ now: '2026-11-25T04:00:00Z' })
    await visit()
    openSettings()
    const saving = deferred()
    a.gates.push(saving)
    typePrice('30')
    const renew = within(claudeCard()).getByRole('button', { name: '续了一期' })
    fireEvent.click(renew)
    fireEvent.click(renew)
    await act(async () => {})
    await act(async () => saving.resolve())
    await waitFor(() => expect(a.ledger().cycles).toHaveLength(2))
    await act(async () => {})
    await waitFor(() => expect(a.actPlan).toHaveBeenCalledTimes(1))
    expect(a.ledger().cycles).toHaveLength(2)
    expect(a.ledger().price).toBe(30)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
    expect(notifyToast).not.toHaveBeenCalledWith(ACTION_FAILED)
  })

  it('账本在别处改过（不是本页存的）：点「续了一期」仍按看着的那一版提交、被拒', async () => {
    const a = ledgerApi({ now: '2026-09-21T04:00:00Z' })
    await visit()
    await waitFor(() => expect(multiplier()).toBe(formatMultiplier(751 / 20)))
    a.elsewhere({ price: 30 })
    fireEvent.click(within(claudeCard()).getByRole('button', { name: '续了一期' }))
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith(ACTION_FAILED))
    expect(a.actPlan.mock.calls[0][0].expectedVersion).toBe(1)
    expect(a.ledger().cycles).toHaveLength(1)
  })
})

describe('第一次设置', () => {
  it('没设过订阅，照提示值回车：订阅费、账单日齐全交上去，存上', async () => {
    const a = ledgerApi({ plan: UNSET, metadata: { type: 'Pro', suggestedPrice: 20, suggestedBillingDay: 20 } })
    await visit()
    openSettings()
    fireEvent.keyDown(screen.getByLabelText('订阅费'), { key: 'Enter' })
    await waitFor(() => expect(a.ledger().price).toBe(20))
    expect(a.savePlan.mock.calls[0][0]).toMatchObject({ expectedVersion: 0, price: 20, billingDay: 20, autoRenew: false })
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })
})

describe('切回后改订阅设置', () => {
  it('切回马上打开设置、后台读到别处改过扣费日：弹层里扣费日换成新的，只改订阅费存进去的扣费日是新的', async () => {
    const a = ledgerApi()
    ;(await visit()).unmount()
    a.elsewhere({ billingDay: 5 })
    const later = deferred()
    a.total = 1000
    a.queryPlan.mockImplementation(({ cycleId }) => later.promise.then(() => ({ success: true, data: { version: a.ledger().version, cycleId, total: a.total, models: [] } })))
    render(<PlanManagementPage />)
    openSettings()
    expect(screen.getByLabelText('扣费日')).toHaveValue('20')
    await act(async () => {})
    await act(async () => later.resolve())
    await waitFor(() => expect(multiplier()).toBe(formatMultiplier(1000 / 20)))
    expect(screen.getByLabelText('扣费日')).toHaveValue('5')
    typePrice('100')
    await waitFor(() => expect(a.ledger().price).toBe(100))
    expect(a.ledger().billingDay).toBe(5)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })

  it('垫着上次的卡（新数字还没出来）就改订阅费：只改订阅费，扣费日照账本最新的，不弹失败', async () => {
    const a = ledgerApi()
    ;(await visit()).unmount()
    a.elsewhere({ billingDay: 5 })
    a.queryPlan.mockImplementation(() => new Promise(() => {}))
    render(<PlanManagementPage />)
    await act(async () => {})
    openSettings()
    typePrice('100')
    await waitFor(() => expect(a.ledger().price).toBe(100))
    expect(a.ledger().billingDay).toBe(5)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })

  it('切回后账本还没读回来就改订阅费：等读回来再按新账本存，不弹失败，扣费日是新的', async () => {
    const a = ledgerApi()
    ;(await visit()).unmount()
    a.elsewhere({ billingDay: 5 })
    const later = deferred()
    const read = a.readPlan.getMockImplementation()
    a.readPlan.mockImplementation((p) => later.promise.then(() => read(p)))
    render(<PlanManagementPage />)
    openSettings()
    typePrice('100')
    await act(async () => {})
    expect(a.savePlan).not.toHaveBeenCalled()
    await act(async () => later.resolve())
    await waitFor(() => expect(a.ledger().price).toBe(100))
    expect(a.ledger().billingDay).toBe(5)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })

  it('上次的卡还没设订阅、别处已经设好：照提示值只改订阅费，扣费日用账本里的，不用提示值', async () => {
    const a = ledgerApi({ plan: UNSET, metadata: { type: 'Pro', suggestedPrice: 20, suggestedBillingDay: 20 } })
    ;(await visit()).unmount()
    a.elsewhere({ ...PLAN, billingDay: 5 })
    const later = deferred()
    const read = a.readPlan.getMockImplementation()
    a.readPlan.mockImplementation((p) => later.promise.then(() => read(p)))
    render(<PlanManagementPage />)
    openSettings()
    typePrice('100')
    await act(async () => {})
    await act(async () => later.resolve())
    await waitFor(() => expect(a.ledger().price).toBe(100))
    expect(a.ledger().billingDay).toBe(5)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })

  it('等账本读回来时统计又变了、又读了一次：接着等最新那次，按它存，不弹失败', async () => {
    const a = ledgerApi()
    ;(await visit()).unmount()
    a.elsewhere({ billingDay: 5 })
    const read = a.readPlan.getMockImplementation()
    const waits = []
    a.readPlan.mockImplementation((p) => {
      if (p.planId !== 'claude') return read(p)
      const d = deferred()
      waits.push(d)
      return d.promise.then(() => read(p))
    })
    render(<PlanManagementPage />)
    openSettings()
    typePrice('100')
    await act(async () => {})
    a.elsewhere({ billingDay: 6 })
    await act(async () => a.emitStats())
    expect(waits).toHaveLength(2)
    await act(async () => waits[0].resolve())
    expect(a.savePlan).not.toHaveBeenCalled()
    await act(async () => waits[1].resolve())
    await waitFor(() => expect(a.ledger().price).toBe(100))
    expect(a.ledger().billingDay).toBe(6)
    expect(notifyToast).not.toHaveBeenCalledWith(SAVE_FAILED)
  })

  it('切回已停的卡、账本还没读回来就连点两次「重新开始」：只重开一期，不弹失败', async () => {
    const a = ledgerApi({ plan: { ...PLAN, stopped: true }, now: '2026-10-05T04:00:00Z' })
    ;(await visit()).unmount()
    const later = deferred()
    const read = a.readPlan.getMockImplementation()
    a.readPlan.mockImplementation((p) => later.promise.then(() => read(p)))
    render(<PlanManagementPage />)
    const restart = within(claudeCard()).getByRole('button', { name: '重新开始，从今天起算' })
    fireEvent.click(restart)
    fireEvent.click(restart)
    await act(async () => {})
    await act(async () => later.resolve())
    await waitFor(() => expect(a.ledger().stopped).toBe(false))
    await act(async () => {})
    await waitFor(() => expect(a.actPlan).toHaveBeenCalledTimes(1))
    expect(a.ledger().cycles).toHaveLength(2)
    expect(notifyToast).not.toHaveBeenCalledWith(ACTION_FAILED)
  })

  it('写入被拒：卡片不停在「—」，马上重读，出新数字', async () => {
    const a = ledgerApi()
    ;(await visit()).unmount()
    a.elsewhere({ billingDay: 5 })
    let n = 0
    a.total = 1000
    a.queryPlan.mockImplementation(({ cycleId }) => (++n === 1 ? new Promise(() => {}) : Promise.resolve({ success: true, data: { version: a.ledger().version, cycleId, total: a.total, models: [] } })))
    a.savePlan.mockImplementation(async () => ({ success: false, error: 'PLAN_CONFLICT' }))
    render(<PlanManagementPage />)
    await act(async () => {})
    expect(multiplier()).toBe(formatMultiplier(751 / 20))
    openSettings()
    typePrice('100')
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith(SAVE_FAILED))
    await waitFor(() => expect(multiplier()).toBe(formatMultiplier(1000 / 20)))
  })
})

describe('停在页里读到新账本版本', () => {
  it('统计变了、后台读到新版本：新数字出来之前还是刚才的数字，不出灰块；出来了原地换', async () => {
    const a = ledgerApi()
    await visit()
    await waitFor(() => expect(multiplier()).toBe(formatMultiplier(751 / 20)))
    a.elsewhere({ price: 40, cycles: [{ ...CYCLE, price: 40 }] })
    const later = deferred()
    a.total = 1000
    a.queryPlan.mockImplementation(({ cycleId }) => later.promise.then(() => ({ success: true, data: { version: a.ledger().version, cycleId, total: a.total, models: [] } })))
    const watch = watchSkeleton()
    await act(async () => a.emitStats())
    expect(multiplier()).toBe(formatMultiplier(751 / 20))
    await act(async () => later.resolve())
    expect(multiplier()).toBe(formatMultiplier(1000 / 40))
    watch.stop()
    expect(watch.seen).toEqual([])
  })

  it('读到新版本后统计中、接着账本又读失败：还是刚才的数字，不变成「—」', async () => {
    const a = ledgerApi()
    await visit()
    await waitFor(() => expect(multiplier()).toBe(formatMultiplier(751 / 20)))
    a.elsewhere({ price: 30 })
    a.queryPlan.mockImplementation(async ({ cycleId }) => ({ success: true, data: { version: a.ledger().version, cycleId, pending: true } }))
    const watch = watchSkeleton()
    await act(async () => a.emitStats())
    a.readPlan.mockImplementation(async () => ({ success: false }))
    await act(async () => a.emitStats())
    expect(multiplier()).toBe(formatMultiplier(751 / 20))
    watch.stop()
    expect(watch.seen).toEqual([])
  })
})
