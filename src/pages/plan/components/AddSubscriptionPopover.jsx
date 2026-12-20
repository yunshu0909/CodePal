/**
 * 添加订阅弹层（P-07 / P-08 / P-09 / P-10）：哪家、每月（币种 + 价格）、扣费日。
 * - 表单状态放在页面层的 useAddSubscriptionForm 里，空态 ↔ 有卡切换时弹层重挂也不丢选中/输入/错误/已建卡 id。
 * - 提示会把本机检测到的对应来源用量算进来；添加成功由页面对新卡保存价格和扣费日。
 * @module pages/plan/components/AddSubscriptionPopover
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { channelLabel } from '../planPresentation'
import { familyOf } from '../channels'
import { formatToken } from '../../usage/calendarUtils'

const FAIL_TEXT = '没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次'

/** @param {object} route @param {object} row @returns {boolean} */
function routeMatchesRow(route, row) {
  if (!route || !row) return false
  if (!route.source && !route.provider) return false
  if (route.source && route.source !== row.source) return false
  if (route.provider) {
    if (!row.provider || row.provider === 'unknown') return false
    if (familyOf(route.provider) !== familyOf(row.provider)) return false
  }
  return true
}
/** @param {Array<object>} templates @param {object} row @returns {object|null} 能对上这条用量的模板 */
export function matchTemplateForRow(templates, row) {
  return (templates || []).find((template) => (template.routes || []).some((route) => routeMatchesRow(route, row))) || null
}
/**
 * 顶部「添加订阅」默认选哪家：有没算进订阅用量且还没加过的第一个；都没有就选第一个还没加过的。
 * 从「归到… → 添加订阅…」来时仍预选能对上的模板。
 * @param {{templates?: Array<object>, plans?: Array<object>, rows?: Array<object>, preselectedId?: string|null}} input
 * @returns {string}
 */
export function pickDefaultTemplateId({ templates = [], plans = [], rows = [], preselectedId = null } = {}) {
  if (preselectedId && templates.some((template) => template.id === preselectedId)) return preselectedId
  const addedIds = new Set()
  for (const plan of plans || []) {
    if (plan?.templateId) addedIds.add(plan.templateId)
    if (plan?.id) addedIds.add(plan.id)
  }
  const available = templates.filter((template) => !addedIds.has(template.id))
  const withUsage = available.find((template) =>
    (rows || []).some((row) => (template.routes || []).some((route) => routeMatchesRow(route, row))))
  if (withUsage) return withUsage.id
  if (available.length) return available[0].id
  return templates[0]?.id || ''
}
/** @param {Array<object>} templates @param {Array<object>} rows @param {object} template @returns {{text: string, matched: boolean}} */
export function addHintText(templates, rows, template) {
  const matching = (rows || []).filter((row) => (template?.routes || []).some((route) => routeMatchesRow(route, row)))
  if (!matching.length) return { text: '本机还没检测到这家的用量', matched: false }
  const labels = [...new Set(matching.map(channelLabel))].join('、')
  const tokens = matching.reduce((sum, row) => sum + (Number(row.tokens) || 0), 0)
  return { text: `会把本机检测到的 ${labels} 算进来：本月 ${formatToken(tokens)}`, matched: true }
}

/**
 * 添加订阅表单状态（挂在页面层，弹层被卸载重建时状态不丢）。
 * @param {{templates?: Array<object>, plans?: Array<object>, rows?: Array<object>, onAdd: Function}} input
 * @returns {object}
 */
export function useAddSubscriptionForm({ templates = [], plans = [], rows = [], onAdd } = {}) {
  const [open, setOpen] = useState(false)
  const [preselectedId, setPreselectedId] = useState(null)
  const [templateId, setTemplateId] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [draft, setDraft] = useState({ price: '', billingDay: '6' })
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const touchedTemplate = useRef(false)
  const dirtyCurrency = useRef(false)
  const createdPlanIdRef = useRef(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const openAdd = useCallback((preselected = null) => {
    const first = pickDefaultTemplateId({ templates, plans, rows, preselectedId: preselected })
    const chosen = templates.find((t) => t.id === first) || templates[0] || null
    touchedTemplate.current = false
    dirtyCurrency.current = false
    createdPlanIdRef.current = null
    setPreselectedId(preselected && templates.some((t) => t.id === preselected) ? preselected : null)
    setTemplateId(first)
    setCurrency(chosen?.currency || 'USD')
    setDraft({ price: '', billingDay: '6' })
    setSubmitted(false)
    setSaving(false)
    setError('')
    setOpen(true)
  }, [templates, plans, rows])
  const close = useCallback(() => setOpen(false), [])

  const chosen = templates.find((t) => t.id === templateId) || templates[0] || null
  // 切换哪家时，没动过币种就跟着模板默认币种走
  useEffect(() => {
    if (open && !dirtyCurrency.current && chosen?.currency) setCurrency(chosen.currency)
  }, [open, chosen?.id, chosen?.currency])
  // 顶部打开时没算进订阅的用量可能还在读：刚读回来、用户又没手动改过哪家，就换成默认该选的那家
  useEffect(() => {
    if (!open || preselectedId || touchedTemplate.current || createdPlanIdRef.current) return
    const preferred = pickDefaultTemplateId({ templates, plans, rows, preselectedId })
    if (preferred) setTemplateId((old) => (old === preferred ? old : preferred))
  }, [open, preselectedId, templates, plans, rows])

  const price = draft.price.trim() === '' ? NaN : Number(draft.price)
  const billingDay = draft.billingDay.trim() === '' ? NaN : Number(draft.billingDay)
  const priceInvalid = !Number.isFinite(price) || price <= 0
  const dayInvalid = !Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31

  const selectTemplate = useCallback((value) => {
    touchedTemplate.current = true
    setTemplateId(value)
  }, [])
  const changeCurrency = useCallback((value) => {
    dirtyCurrency.current = true
    setCurrency(value)
  }, [])
  const setPrice = useCallback((value) => setDraft((old) => ({ ...old, price: value })), [])
  const setBillingDay = useCallback((value) => setDraft((old) => ({ ...old, billingDay: value })), [])

  const submit = useCallback(async () => {
    if (saving || !open || !chosen) return null
    setSubmitted(true)
    if (priceInvalid || dayInvalid) return null
    touchedTemplate.current = true
    setSaving(true)
    setError('')
    let result = null
    try {
      result = await onAdd({
        templateId: chosen.id,
        currency,
        currencyChanged: dirtyCurrency.current && currency !== chosen.currency,
        price,
        billingDay,
        createdPlanId: createdPlanIdRef.current,
      })
    } catch {}
    if (!alive.current) return result
    if (result?.success === false) {
      if (result.createdPlanId) createdPlanIdRef.current = result.createdPlanId
      setSaving(false)
      setError(result.message || FAIL_TEXT)
      return result
    }
    setSaving(false)
    setOpen(false)
    return result
  }, [saving, open, chosen, priceInvalid, dayInvalid, onAdd, currency, price, billingDay])

  return {
    open, openAdd, close,
    templateId, template: chosen, currency,
    priceText: draft.price, billingDayText: draft.billingDay,
    submitted, saving, error, priceInvalid, dayInvalid,
    locked: Boolean(createdPlanIdRef.current),
    selectTemplate, changeCurrency, setPrice, setBillingDay, submit,
  }
}

/** @param {{form: object, templates?: Array<object>, rows?: Array<object>}} props @returns {JSX.Element} */
export default function AddSubscriptionPopover({ form, templates = [], rows = [] }) {
  const root = useRef(null)
  usePopoverDismiss(root, form.close)
  const template = form.template
  const hint = template ? addHintText(templates, rows, template) : { text: '本机还没检测到这家的用量', matched: false }
  return (
    <div
      className="plan-pop np-pop plan-pop--arrow plan-add-pop"
      ref={root}
      role="dialog"
      aria-label="添加订阅"
      data-testid="plan-add-popover"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
          e.preventDefault()
          void form.submit()
        }
      }}
    >
      <div className="np-pop-title">添加订阅</div>
      <label className="plan-pop-row">
        <span>哪家</span>
        <div className="np-in plan-in plan-in--select">
          <select
            aria-label="哪家"
            value={form.templateId}
            disabled={form.saving || form.locked}
            onChange={(e) => form.selectTemplate(e.target.value)}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
      </label>
      <div className="plan-pop-row">
        <span>每月</span>
        <div className="plan-fee-row">
          <div className="np-in plan-in plan-in--select plan-currency-select">
            <select
              aria-label="币种"
              value={form.currency}
              disabled={form.saving || form.locked}
              onChange={(e) => form.changeCurrency(e.target.value)}
            >
              <option value="USD">$</option>
              <option value="CNY">¥</option>
            </select>
          </div>
          <div className={`np-in plan-in plan-price-input ${form.saving ? 'plan-busy' : ''}`}>
            <input
              aria-label="订阅费"
              inputMode="decimal"
              placeholder="0"
              value={form.priceText}
              disabled={form.saving}
              aria-invalid={form.submitted && form.priceInvalid}
              onChange={(e) => form.setPrice(e.target.value)}
            />
          </div>
        </div>
      </div>
      <label className="plan-pop-row">
        <span>扣费日</span>
        <div className={`np-in plan-in ${form.saving ? 'plan-busy' : ''}`}>
          <input
            aria-label="扣费日"
            inputMode="numeric"
            placeholder="1–31"
            value={form.billingDayText}
            disabled={form.saving}
            aria-invalid={form.submitted && form.dayInvalid}
            onChange={(e) => form.setBillingDay(e.target.value)}
          />
        </div>
      </label>
      {form.submitted && form.priceInvalid && <div className="np-pop-hint bad plan-invalid-msg">订阅费要填大于 0 的数字</div>}
      {form.submitted && form.dayInvalid && <div className="np-pop-hint bad plan-invalid-msg">扣费日填 1 到 31</div>}
      {form.error && <div className="np-pop-hint bad plan-save-error">{form.error}</div>}
      <div className="np-pop-hint plan-add-hint">{hint.text}</div>
      <div className="plan-pop-ft">
        <Button size="sm" disabled={form.saving} onClick={form.close}>取消</Button>
        <Button variant="primary" size="sm" disabled={form.saving || !template} onClick={() => void form.submit()}>
          {form.saving ? '添加中…' : '添加'}
        </Button>
      </div>
    </div>
  )
}
