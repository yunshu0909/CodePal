/**
 * 套餐的渠道设置：哪些「工具 + 供应商」的用量算进这张卡；也可以改名、改币种、从列表移走。
 * - 改完点保存才生效；保存失败留着刚填的。
 * - key 尾号只作提示：说明这条渠道「现在」配的是哪把 key，不代表历史记录用的就是它。
 * @module pages/plan/ChannelPopover
 */
import React, { useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { SOURCE_LABELS, PROVIDER_LABELS, familyOf, tailsForRoute } from '../channels'

/** @param {object} props @returns {JSX.Element} */
export default function ChannelPopover({ plan, keyHints = [], onSave, onRemove, onClose, currencyLocked = false }) {
  const [name, setName] = useState(plan.name)
  const [currency, setCurrency] = useState(plan.currency)
  const [routes, setRoutes] = useState(() => plan.routes.map((r) => ({ source: r.source || '', provider: r.provider || '', modelPrefix: r.modelPrefix || '', pinned: r.pinned === true })))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const root = useRef(null)
  const dismissed = usePopoverDismiss(root, onClose)
  const setRoute = (index, patch) => setRoutes((old) => old.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  const cleaned = routes
    .map((r) => ({ ...Object.fromEntries(Object.entries({ source: r.source, provider: r.provider.trim().toLowerCase(), modelPrefix: r.modelPrefix.trim().toLowerCase() }).filter(([, v]) => v)), ...(r.pinned ? { pinned: true } : {}) }))
    .filter((r) => r.source || r.provider || r.modelPrefix)
  const badProvider = routes.some((r) => r.provider.trim() && !/^[a-z0-9._/-]+$/i.test(r.provider.trim()))
  async function save() {
    if (busy || dismissed.current || !name.trim() || badProvider) return
    setBusy(true)
    setFailed(false)
    let ok = false
    try {
      ok = (await onSave({ name: name.trim(), currency, routes: cleaned }))?.success !== false
    } catch {}
    if (ok) {
      dismissed.current = true
      onClose()
    } else {
      setBusy(false)
      setFailed(true)
    }
  }
  const currencyChanged = currency !== plan.currency
  const hint = failed
    ? '没保存上，再试一次。'
    : currencyChanged
      ? `改币种不会换算已经填的订阅费：保存后记得在「订阅费」里改成${currency === 'CNY' ? '人民币' : '美元'}的价格，否则倍数不对。`
    : badProvider
      ? '供应商只能填英文字母、数字和 - _ . /'
      : cleaned.length
        ? '这些渠道的用量算进这张卡。两张卡要同一条渠道时，写得更细的那张拿走；一样细就放进「待确认」。'
        : '还没有渠道：这张卡不会算到任何用量。'
  return (
    <div
      className="plan-pop np-pop plan-pop-wide"
      ref={root}
      role="dialog"
      aria-label={`${plan.name} 的渠道`}
      data-testid="plan-channel-popover"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
          e.preventDefault()
          void save()
        }
      }}
    >
      <div className="plan-pop-title">{plan.name} 的渠道</div>
      <label className="plan-pop-row">
        <span>名字</span>
        <div className="plan-in np-in">
          <input aria-label="套餐名字" value={name} maxLength={40} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </div>
      </label>
      <label className="plan-pop-row">
        <span>币种</span>
        <div className="plan-in np-in">
          <select aria-label="币种" value={currency} disabled={busy || currencyLocked} title={currencyLocked ? '已经填过订阅费，币种不能改；要换币种请新加一张卡' : undefined} onChange={(e) => setCurrency(e.target.value)}>
            <option value="USD">美元 $</option>
            <option value="CNY">人民币 ¥</option>
          </select>
        </div>
      </label>
      <div className="plan-pop-lab">渠道（工具 + 供应商）</div>
      {routes.map((route, index) => {
        const tails = tailsForRoute({ source: route.source, provider: route.provider.trim() }, keyHints, familyOf)
        return (
          <div className="plan-route-row" key={index} data-testid="plan-route-row">
            <div className="plan-in np-in">
              <select aria-label={`第 ${index + 1} 条的工具`} value={route.source} disabled={busy} onChange={(e) => setRoute(index, { source: e.target.value })}>
                <option value="">任意工具</option>
                {Object.entries(SOURCE_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </div>
            <div className="plan-in np-in">
              <input aria-label={`第 ${index + 1} 条的供应商`} list="plan-provider-options" placeholder="任意供应商" value={route.provider} disabled={busy} onChange={(e) => setRoute(index, { provider: e.target.value })} />
            </div>
            <span className="plan-route-tail" title="这条渠道现在配的 key 的尾号，只作提示">{route.pinned ? '指定 ' : ''}{tails.length ? `key …${tails.join(' / …')}` : ''}</span>
            <Button variant="ghost" size="sm" aria-label={`删掉第 ${index + 1} 条`} disabled={busy} onClick={() => setRoutes((old) => old.filter((_, i) => i !== index))}>
              ×
            </Button>
          </div>
        )
      })}
      <datalist id="plan-provider-options">
        {Object.entries(PROVIDER_LABELS).filter(([id]) => id !== 'unknown').map(([id, label]) => (
          <option key={id} value={id}>{label}</option>
        ))}
      </datalist>
      <Button variant="ghost" size="sm" disabled={busy || routes.length >= 12} onClick={() => setRoutes((old) => [...old, { source: '', provider: '', modelPrefix: '' }])}>
        + 加一条渠道
      </Button>
      <div className={`plan-hint ${failed || badProvider || currencyChanged ? 'plan-warn' : ''}`}>{hint}</div>
      <div className="plan-pop-actions">
        <Button variant="ghost" size="sm" className="plan-danger-link" disabled={busy} onClick={onRemove}>
          从列表移走
        </Button>
        <span />
        <Button size="sm" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" size="sm" disabled={busy || !name.trim() || badProvider} onClick={() => void save()}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </div>
    </div>
  )
}
