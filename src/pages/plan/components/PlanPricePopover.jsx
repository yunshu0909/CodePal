/**
 * 改价格 / 填订阅费 弹层（P-01 / P-03 / P-09 / P-10）。
 * 锚定在卡头按钮下方；字段：每月（这张卡的币种）、扣费日、算进来的用量（只读）。
 * 保存走 usePlanData 的保存；失败保留填的数并在弹层里写红字。
 * @module pages/plan/components/PlanPricePopover
 */
import React, { useEffect, useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { currencySymbol, exchangeRateHint } from '../planPresentation'
import { routeLabel, sourceLabel, providerLabel } from '../channels'
import { getPricingExchangeRate } from '../../../store/costCalculator'

const FAIL_TEXT = '没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次'
const parsePrice = (text) => (text.trim() === '' ? NaN : Number(text))
const parseDay = (text) => (text.trim() === '' ? NaN : Number(text))

/** @param {object} props @returns {JSX.Element} */
export default function PlanPricePopover({ name, plan, metadata, currency = 'USD', routes = [], onSave, onClose }) {
  const initialPrice = plan?.price ?? metadata?.suggestedPrice ?? ''
  const initialDay = plan?.billingDay ?? metadata?.suggestedBillingDay ?? ''
  const [draft, setDraft] = useState({ price: String(initialPrice), billingDay: String(initialDay) })
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const root = useRef(null)
  const alive = useRef(true)
  const dirty = useRef({ price: false, billingDay: false })
  const dismissed = usePopoverDismiss(root, onClose)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  // 弹层开着时后台读到新账本：没输入过的格子跟着换
  useEffect(() => {
    const follow = {
      ...(!dirty.current.price && plan?.price != null ? { price: String(plan.price) } : {}),
      ...(!dirty.current.billingDay && plan?.billingDay != null ? { billingDay: String(plan.billingDay) } : {})
    }
    if (Object.keys(follow).length) setDraft((old) => ({ ...old, ...follow }))
  }, [plan?.price, plan?.billingDay])

  const price = parsePrice(draft.price)
  const billingDay = parseDay(draft.billingDay)
  const priceInvalid = !Number.isFinite(price) || price <= 0
  const dayInvalid = !Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31
  const showInvalid = submitted && (priceInvalid || dayInvalid)

  async function submit() {
    if (saving || dismissed.current) return
    setSubmitted(true)
    if (priceInvalid || dayInvalid) return
    // 只交用户动过的格子；没动过的交给 usePlanData 按写入那一刻的账本补齐（账本还没设过才用这里的提示值）
    const value = {}
    const fallback = {}
    ;(dirty.current.price ? value : fallback).price = price
    ;(dirty.current.billingDay ? value : fallback).billingDay = billingDay
    const saved = plan?.price != null && plan?.billingDay != null
    if (!Object.keys(value).length && saved) return
    if (!saved && Object.keys(fallback).length) value.fallback = fallback
    setSaving(true)
    setError('')
    let result = null
    try {
      result = await onSave(value)
    } catch {}
    if (!alive.current) return
    if (result?.success === false) {
      setSaving(false)
      setError(FAIL_TEXT)
      return
    }
    if (dismissed.current) return
    dismissed.current = true
    onClose()
  }

  const DEFAULT_PROVIDER = { claude: 'anthropic', codex: 'openai', agy: 'google', kimi: 'moonshot', minimax: 'minimax', dsh: 'deepseek', zcode: 'baiduqianfan' }
  const sourceText = routes.length
    ? routes.map((route) => (route.source && !route.provider && DEFAULT_PROVIDER[route.source]
        ? `${sourceLabel(route.source)} · ${providerLabel(DEFAULT_PROVIDER[route.source])}`
        : routeLabel(route))).join('、')
    : '还没设渠道'
  const hint = currency === 'CNY' ? `按人民币填；${exchangeRateHint(getPricingExchangeRate())}` : '按美元填'
  return (
    <div
      className="plan-pop np-pop plan-pop--arrow plan-price-pop"
      ref={root}
      role="dialog"
      aria-label={`${name} 的订阅费`}
      data-testid="plan-price-popover"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
          e.preventDefault()
          void submit()
        }
      }}
    >
      <div className="np-pop-title">{name} 的订阅费</div>
      {metadata?.type && metadata.type !== '未知' && (
        <div className="plan-pop-row">
          <span>档位</span>
          <div className="plan-readonly" title={metadata.type}>{metadata.type}</div>
        </div>
      )}
      <label className="plan-pop-row">
        <span>每月</span>
        <div className={`np-in plan-in ${saving ? 'plan-busy' : ''}`}>
          <span className="plan-currency">{currencySymbol(currency)}</span>
          <input
            aria-label="订阅费"
            inputMode="decimal"
            autoFocus
            placeholder="0"
            value={draft.price}
            disabled={saving}
            aria-invalid={showInvalid && priceInvalid}
            onChange={(e) => {
              dirty.current.price = true
              const next = e.target.value
              setDraft((old) => ({ ...old, price: next }))
            }}
          />
        </div>
      </label>
      <label className="plan-pop-row">
        <span>扣费日</span>
        <div className={`np-in plan-in ${saving ? 'plan-busy' : ''}`}>
          <input
            aria-label="扣费日"
            inputMode="numeric"
            placeholder="1–31"
            value={draft.billingDay}
            disabled={saving}
            aria-invalid={showInvalid && dayInvalid}
            onChange={(e) => {
              dirty.current.billingDay = true
              const next = e.target.value
              setDraft((old) => ({ ...old, billingDay: next }))
            }}
          />
        </div>
      </label>
      <div className="plan-pop-row">
        <span>算进来</span>
        <div className="plan-readonly plan-sources-text" title={sourceText}>{sourceText}</div>
      </div>
      {submitted && priceInvalid && <div className="np-pop-hint bad plan-invalid-msg">订阅费要填大于 0 的数字</div>}
      {submitted && dayInvalid && <div className="np-pop-hint bad plan-invalid-msg">扣费日填 1 到 31</div>}
      {error && <div className="np-pop-hint bad plan-save-error">{error}</div>}
      <div className="np-pop-hint">{hint}</div>
      <div className="plan-pop-ft">
        <Button size="sm" disabled={saving} onClick={onClose}>取消</Button>
        <Button variant="primary" size="sm" disabled={saving} onClick={() => void submit()}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </div>
  )
}