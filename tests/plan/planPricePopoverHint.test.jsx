/** 人民币订阅费弹层的汇率提示跟着当前生效价格表走。 @module tests/plan/planPricePopoverHint */
import React from 'react'
import { it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import PlanPricePopover from '../../src/pages/plan/components/PlanPricePopover'
import pricing from '../../src/config/pricing.json'
import { setPricingOverride } from '../../src/store/costCalculator'

afterEach(() => {
  cleanup()
  // 还原成随包价格表，避免把 override 留给同文件后面的用例
  setPricingOverride(pricing)
})

const renderPricePopover = (currency = 'CNY') => render(
  <PlanPricePopover
    name="智谱 GLM Coding Plan"
    plan={{ cycles: [], version: 0 }}
    metadata={{ type: '未知', suggestedPrice: null, suggestedBillingDay: null }}
    currency={currency}
    routes={[]}
    onSave={async () => ({ success: true })}
    onClose={() => {}}
  />
)

it('人民币弹层提示使用当前价格表的汇率 6.7017', () => {
  renderPricePopover('CNY')
  expect(screen.getByText('按人民币填；算比例时按 1 美元 = 6.7017 元折算')).toBeVisible()
})

it('汇率更新后提示跟着当前生效价格表走，最多保留 4 位小数并去掉末尾 0', () => {
  setPricingOverride({ ...pricing, exchangeRate: 6.72534 })
  const { unmount } = renderPricePopover('CNY')
  expect(screen.getByText('按人民币填；算比例时按 1 美元 = 6.7253 元折算')).toBeVisible()
  unmount()

  setPricingOverride({ ...pricing, exchangeRate: 7 })
  renderPricePopover('CNY')
  expect(screen.getByText('按人民币填；算比例时按 1 美元 = 7 元折算')).toBeVisible()
})

it('取不到汇率时人民币弹层写兜底文案', () => {
  setPricingOverride({ ...pricing, exchangeRate: null })
  renderPricePopover('CNY')
  expect(screen.getByText('按人民币填；算比例时按价格表里的汇率折算')).toBeVisible()
})

it('美元弹层提示不受汇率影响', () => {
  renderPricePopover('USD')
  expect(screen.getByText('按美元填')).toBeVisible()
})