/** Anchored missing-model price editor for the usage monitor page. @module pages/usage/components/PriceFillPopover */
import { useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import { toast } from '../../../components/Toast'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { setPricingOverride } from '../../../store/costCalculator'

const FIELDS = [
  ['input', '输入'],
  ['output', '输出'],
  ['cacheRead', '缓存读'],
  ['cacheWrite', '缓存写'],
]

/** @param {{models: Array<{key:string,name:string}>, onClose: Function, onSaved?: Function}} props @returns {JSX.Element} */
export default function PriceFillPopover({ models, onClose, onSaved }) {
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(models.map((model) => [model.key, Object.fromEntries(FIELDS.map(([field]) => [field, '']))]))
  )
  const [invalid, setInvalid] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const root = useRef(null)
  const dismissed = usePopoverDismiss(root, onClose)

  const close = () => {
    dismissed.current = true
    onClose()
  }

  const update = (modelKey, field, value) => {
    setDraft((old) => ({ ...old, [modelKey]: { ...old[modelKey], [field]: value } }))
    setInvalid((old) => old.filter((key) => key !== `${modelKey}.${field}`))
    setError('')
  }

  const save = async () => {
    if (saving || dismissed.current) return
    const parsed = []
    const bad = []
    for (const model of models) {
      const rates = {}
      for (const [field] of FIELDS) {
        const text = String(draft[model.key]?.[field] ?? '').trim()
        const value = text === '' ? NaN : Number(text)
        if (!Number.isFinite(value) || value < 0) bad.push(`${model.key}.${field}`)
        rates[field] = value
      }
      parsed.push({ key: model.key, rates })
    }
    setInvalid(bad)
    if (bad.length) {
      setError('四个价都要填，不能是负数')
      return
    }
    setSaving(true)
    setError('')
    try {
      for (const model of parsed) {
        const result = await window.electronAPI.setPlanLocalPrice({ model: model.key, ...model.rates })
        if (!result || result.success === false) throw new Error(result?.error || 'SAVE_FAILED')
      }
      try {
        const result = await window.electronAPI.getPricingRegistry?.()
        if (result?.success && result.registry) setPricingOverride(result.registry)
      } catch {
        // 价格已经保存；刷新表失败时下次重启会重新读到
      }
      toast.success('价格已保存')
      setSaving(false)
      onSaved?.()
      close()
    } catch {
      setError('保存失败，请重试')
      setSaving(false)
    }
  }

  return (
    <div
      className="uc-price-pop np-pop"
      ref={root}
      role="dialog"
      aria-label="补价格"
      data-testid="price-fill-popover"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
          event.preventDefault()
          void save()
        }
      }}
    >
      <div className="uc-pop-title">补模型价格（每 100 万 Token，美元）</div>
      {models.map((model) => (
        <div className="uc-price-model" key={model.key}>
          <div className="uc-price-model-name" title={model.name}>{model.name}</div>
          <div className="uc-price-grid">
            {FIELDS.map(([field, label]) => (
              <div
                className={`uc-in np-in${saving ? ' uc-in--busy' : ''}`}
                key={field}
              >
                <input
                  inputMode="decimal"
                  placeholder={label}
                  aria-label={`${model.name} ${label}价`}
                  aria-invalid={invalid.includes(`${model.key}.${field}`)}
                  disabled={saving}
                  value={draft[model.key]?.[field] ?? ''}
                  onChange={(event) => update(model.key, field, event.target.value)}
                />
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="uc-pop-hint">填官方价；以后价格表更新了会自动换成官方的</div>
      {error && <div className="uc-pop-error" role="alert">{error}</div>}
      <div className="uc-pop-ft">
        <Button size="sm" disabled={saving} onClick={close}>取消</Button>
        <Button variant="primary" size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </div>
  )
}