/**
 * 补价格弹层（P-04）：列出这期缺价的模型，每个四个输入（美元 / 100 万 Token）。
 * 保存逐个调 setPlanLocalPrice；成功后由卡片重取历史。
 * @module pages/plan/components/MissingPricePopover
 */
import React, { useEffect, useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import { notifyToast } from '../../../components/Toast'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { setPricingOverride } from '../../../store/costCalculator'

const FIELDS = [
  ['input', '输入', '输入价'],
  ['output', '输出', '输出价'],
  ['cacheRead', '缓存读', '缓存读价'],
  ['cacheWrite', '缓存写', '缓存写价'],
]
const emptyDraft = () => Object.fromEntries(FIELDS.map(([key]) => [key, '']))

/** @param {{models: Array<string>, onSaved?: Function, onClose: Function}} props @returns {JSX.Element} */
export default function MissingPricePopover({ models, onSaved, onClose }) {
  const [drafts, setDrafts] = useState(() => Object.fromEntries(models.map((model) => [model, emptyDraft()])))
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const root = useRef(null)
  const alive = useRef(true)
  const dismissed = usePopoverDismiss(root, onClose)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  async function submit() {
    if (saving || dismissed.current) return
    const ratesByModel = {}
    let bad = false
    for (const model of models) {
      const draft = drafts[model] || emptyDraft()
      const rates = Object.fromEntries(FIELDS.map(([key]) => [key, draft[key].trim() === '' ? NaN : Number(draft[key])]))
      if (FIELDS.some(([key]) => !Number.isFinite(rates[key]) || rates[key] < 0)) bad = true
      ratesByModel[model] = rates
    }
    setInvalid(bad)
    if (bad) return
    setSaving(true)
    setError('')
    let ok = true
    try {
      for (const model of models) {
        const result = await window.electronAPI.setPlanLocalPrice({ model, ...ratesByModel[model] })
        if (result?.success === false) {
          ok = false
          break
        }
      }
    } catch {
      ok = false
    }
    if (!alive.current) return
    if (!ok) {
      setSaving(false)
      setError('价格保存失败')
      notifyToast({ message: '价格保存失败', type: 'error' })
      return
    }
    try {
      const registry = await window.electronAPI.getPricingRegistry?.()
      if (registry?.success && registry.registry) setPricingOverride(registry.registry)
    } catch {}
    notifyToast({ message: '价格已保存', type: 'success' })
    if (dismissed.current) return
    dismissed.current = true
    onSaved?.()
    onClose()
  }

  return (
    <div
      className="plan-pop np-pop plan-pop--arrow plan-missing-pop"
      ref={root}
      role="dialog"
      aria-label="补价格"
      data-testid="plan-missing-price-popover"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
          e.preventDefault()
          void submit()
        }
      }}
    >
      <div className="np-pop-title">补模型价格（每 100 万 Token，美元）</div>
      {models.map((model) => (
        <div className="plan-missing-model" key={model}>
          <div className="plan-missing-name">{model}</div>
          <div className="plan-missing-grid">
            {FIELDS.map(([key, label, suffix]) => (
              <label className="np-in plan-in" key={key}>
                <input
                  aria-label={`${model} ${suffix}`}
                  inputMode="decimal"
                  placeholder={label}
                  value={(drafts[model] || {})[key] || ''}
                  disabled={saving}
                  aria-invalid={invalid}
                  onChange={(e) => {
                    const value = e.target.value
                    setDrafts((old) => ({
                      ...old,
                      [model]: { ...(old[model] || emptyDraft()), [key]: value }
                    }))
                  }}
                />
              </label>
            ))}
          </div>
        </div>
      ))}
      {invalid && <div className="np-pop-hint bad plan-invalid-msg">四个价都要填，不能是负数。</div>}
      {error && <div className="np-pop-hint bad plan-save-error">{error}</div>}
      <div className="np-pop-hint">填官方价；以后价格表更新了会自动换成官方的</div>
      <div className="plan-pop-ft">
        <Button size="sm" disabled={saving} onClick={onClose}>取消</Button>
        <Button variant="primary" size="sm" disabled={saving} onClick={() => void submit()}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </div>
  )
}