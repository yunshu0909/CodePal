/** Plan display helpers (3.0.1 D4). @module tests/planPresentation */
import { it, expect } from 'vitest'
import {
  formatMultiplier, formatUSD, formatUsdAmount, formatFee, feeInUSD, describePlan,
  buildPlanView, fallbackCycles, noFeePeriod,
} from '../../src/pages/plan/planPresentation'

it('TC-008 multiplier format: one decimal below 100, whole number at 100+', () => {
  expect(formatMultiplier(9.96)).toBe('10.0×')
  expect(formatMultiplier(14.74)).toBe('14.7×')
  expect(formatMultiplier(99.94)).toBe('99.9×')
  expect(formatMultiplier(100)).toBe('100×')
  expect(formatMultiplier(123.4)).toBe('123×')
  expect(formatMultiplier(0)).toBe('0.0×')
  expect(formatMultiplier(null)).toBe('—')
})
it('TC-009 legacy describePlan still formats values without using old layout', () => {
  const d = describePlan({
    plan: { cycles: [{ start: '2026-08-20', end: '2026-09-20', price: 20 }], stopped: false },
    cycle: { start: '2026-08-20', end: '2026-09-20', price: 20 },
    usage: { total: 751, models: [] },
    today: '2026-09-16',
  })
  expect(d.multiplier).toBe(formatMultiplier(751 / 20))
  expect(d.subtitle).toBe('省了 $731')
  expect(d.remaining).toBe('还剩 4 天')
  expect(d.progress).toBe(27 / 31)
})
it('TC-012 USD amount helpers keep grouping, rounding and small amounts', () => {
  expect(formatUSD(3498.4)).toBe('$3,498')
  expect(formatUSD(0)).toBe('$0')
  expect(formatUSD(null)).toBe('—')
  expect(formatUsdAmount(1843)).toBe('$1,843')
  expect(formatUsdAmount(428.4)).toBe('$428')
  expect(formatUsdAmount(0.07)).toBe('$0.07')
  expect(formatUsdAmount(null)).toBe('—')
  expect(formatFee(125)).toBe('$125')
  expect(formatFee(19.99)).toBe('$19.99')
})
it('P-01/CNY fee in USD uses the cycle exchange rate', () => {
  expect(feeInUSD({ price: 100, exchangeRate: 6.73 }, 'CNY')).toBeCloseTo(14.8588, 3)
  expect(feeInUSD({ price: 100, exchangeRate: 7 }, 'USD')).toBe(100)
  expect(feeInUSD({ price: 100, exchangeRate: null }, 'CNY')).toBeNull()
})
it('P-01 buildPlanView selects current cycle by default, 至少 on partial missing, shortfall orange', () => {
  const cycles = [
    { id: 'a', start: '2026-11-06', end: '2026-12-06', price: 100, valueUSD: 50, multiplier: 0.5, breakevenDay: null, missingModels: [], failedSources: [] },
    { id: 'b', start: '2026-12-06', end: '2027-01-06', price: 100, valueUSD: 225, multiplier: 2.25, breakevenDay: 2, missingModels: ['GPT-6.3 Astra'], failedSources: [] },
  ]
  const plan = { price: 100, billingDay: 6, cycles: [{ id: 'b', start: '2026-12-06', end: '2027-01-06', price: 100 }], stopped: false }
  const view = buildPlanView({ plan, cycles, selectedIndex: -1, today: '2026-12-20', currency: 'USD' })
  expect(view.multiplierText).toBe('2.3×')
  expect(view.heroPrefix).toBe('至少 ')
  expect(view.breaker).toEqual({ tone: 'green', text: '扣费后第 2 天回本' })
  expect(view.feeText).toBe('按官方价约值 $225 / 订阅费 $100')
  expect(view.tag).toEqual({ text: '缺价', tone: 'orange' })
  const past = buildPlanView({ plan, cycles, selectedIndex: 0, today: '2026-12-20', currency: 'USD' })
  expect(past.isCurrent).toBe(false)
  expect(past.rangeText).toBe('11.06–12.06')
  expect(past.breaker).toEqual({ tone: 'orange', text: '那期没回本' })
  expect(past.tag).toEqual({ text: '缺价', tone: 'orange' })
})
it('动-02.3 没回本写清是第几天：头 7 天写「才」，满 7 天以后不写；回本写扣费后第几天', () => {
  const at = (today, extra = {}) => buildPlanView({
    plan: { price: 30, billingDay: 20, cycles: [{ id: 'b', start: '2026-12-20', end: '2027-01-20', price: 30 }], stopped: false },
    cycles: [{ id: 'b', start: '2026-12-20', end: '2027-01-20', price: 30, valueUSD: 12, multiplier: 0.4, breakevenDay: null, missingModels: [], failedSources: [], ...extra }],
    today,
  }).breaker
  expect(at('2026-12-20')).toEqual({ tone: 'orange', text: '才第 1 天，还差 $18 回本' })
  expect(at('2026-12-22')).toEqual({ tone: 'orange', text: '才第 3 天，还差 $18 回本' })
  expect(at('2026-12-26').text).toBe('才第 7 天，还差 $18 回本')
  expect(at('2026-12-27').text).toBe('第 8 天，还差 $18 回本')
  expect(at('2027-01-19').text).toBe('第 31 天，还差 $18 回本')
  expect(at('2026-12-24', { valueUSD: 45, multiplier: 1.5, breakevenDay: 4 })).toEqual({ tone: 'green', text: '扣费后第 4 天回本' })
})
it('P-04/05 full missing and failedSources produce the right view state', () => {
  const plan = { price: 100, billingDay: 6, cycles: [{ id: 'b', start: '2026-12-06', end: '2027-01-06', price: 100 }], stopped: false }
  const full = buildPlanView({
    plan, cycles: [{ id: 'b', start: '2026-12-06', end: '2027-01-06', price: 100, valueUSD: null, multiplier: null, missingModels: ['A', 'B'], failedSources: [] }],
    selectedIndex: -1, today: '2026-12-20', currency: 'USD',
  })
  expect(full.fullMissing).toBe(true)
  expect(full.multiplierText).toBe('—')
  const fail = buildPlanView({
    plan, cycles: [{ id: 'b', start: '2026-12-06', end: '2027-01-06', price: 100, valueUSD: null, multiplier: null, failedSources: [{ id: 'codex', code: 'EACCES', path: '~/.codex/sessions' }] }],
    selectedIndex: -1, today: '2026-12-20', currency: 'USD',
  })
  expect(fail.selectedFail).toBe(true)
  expect(fail.tag).toEqual({ text: '读不出', tone: 'red' })
  expect(fail.failLines).toEqual(['Codex 的记录读不出：没有权限读 ~/.codex/sessions'])
})
it('P-03 no fee period and fallback cycles from queryPlan', () => {
  expect(noFeePeriod({}, {}, '2026-12-20')).toEqual({ start: '2026-12-01', withDay: false })
  expect(noFeePeriod({}, { suggestedBillingDay: 13 }, '2026-12-20')).toEqual({ start: '2026-12-13', withDay: true })
  expect(noFeePeriod({}, { suggestedBillingDay: 25 }, '2026-12-20')).toEqual({ start: '2026-11-25', withDay: true })
  const cycles = fallbackCycles(
    { cycles: [{ id: 'c', start: '2026-08-20', end: '2026-09-20', price: 20 }] },
    { total: 40, models: [{ name: 'x', cost: null }], exchangeRate: 7 },
  )
  expect(cycles).toHaveLength(1)
  expect(cycles[0]).toMatchObject({ valueUSD: 40, multiplier: 2, missingModels: ['x'], failedSources: [] })
})

it('审核2-2 人民币无汇率时倍数/回本为—，订阅费仍按原币种显示', () => {
  const plan = { price: 100, billingDay: 1, cycles: [{ id: 'c', start: '2026-12-01', end: '2027-01-01', price: 100 }], stopped: false }
  const view = buildPlanView({
    plan,
    cycles: [{ id: 'c', start: '2026-12-01', end: '2027-01-01', price: 100, valueUSD: 225, multiplier: 2.25, breakevenDay: 2, missingModels: [], failedSources: [], exchangeRate: null }],
    selectedIndex: -1, today: '2026-12-20', currency: 'CNY',
  })
  expect(view.multiplierText).toBe('—')
  expect(view.breaker).toBeNull()
  expect(view.feeText).toBe('按官方价约值 $225 / 订阅费 ¥100')
})
