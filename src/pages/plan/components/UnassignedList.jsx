/**
 * 「没算进订阅的用量」表单卡（P-08）：每行写清为什么没算进去，右侧归到… 菜单。
 * - 归到订阅 / 按量付费 / 改回没归属 / 添加订阅… 都交给页面处理并重取。
 * @module pages/plan/components/UnassignedList
 */
import React, { useLayoutEffect, useRef, useState } from 'react'
import Button from '../../../components/Button/Button'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { formatToken } from '../../usage/calendarUtils'
import { channelLabel, formatUsdAmount, isAmbiguousReason, reasonText } from '../planPresentation'

/** @param {{plans: Array<object>, row: object, onPickPlan: Function, onPickPayg: Function, onOpenAdd: Function, onClose: Function}} props @returns {JSX.Element} */
function AssignMenu({ plans, row, onPickPlan, onPickPayg, onOpenAdd, onClose }) {
  const root = useRef(null)
  const [placement, setPlacement] = useState('down')
  const [maxHeight, setMaxHeight] = useState(null)
  usePopoverDismiss(root, onClose)
  useLayoutEffect(() => {
    const el = root.current
    const anchor = el?.parentElement
    if (!el || !anchor) return undefined
    const scroller = el.closest('.np-scroll')
    const measure = () => {
      const rect = anchor.getBoundingClientRect()
      const menuHeight = el.scrollHeight || el.offsetHeight || 0
      const bounds = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
      const below = bounds.bottom - rect.bottom - 6
      const above = rect.top - bounds.top - 6
      const nextPlacement = below >= menuHeight || below >= above ? 'down' : 'up'
      setPlacement(nextPlacement)
      const space = nextPlacement === 'down' ? below : above
      setMaxHeight(menuHeight > 0 && space > 0 && space < menuHeight ? Math.floor(space) : null)
    }
    measure()
    window.addEventListener('resize', measure)
    scroller?.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      scroller?.removeEventListener('scroll', measure, true)
    }
  }, [plans.length, row.reason])
  return (
    <div
      className={`np-menu plan-assign-menu${placement === 'up' ? ' plan-assign-menu--up' : ''}`}
      ref={root}
      role="menu"
      aria-label="归到"
      data-testid="plan-assign-menu"
      style={maxHeight ? { maxHeight, overflowY: 'auto' } : undefined}
    >
      {plans.map((plan) => (
        <button
          type="button"
          role="menuitem"
          key={plan.id}
          className="np-mitem plan-menu-item"
          onClick={() => { onClose(); onPickPlan(plan) }}
        >
          <span className="tx">
            <b>{plan.name}</b>
            <span>算进这份订阅的比例</span>
          </span>
        </button>
      ))}
      <button
        type="button"
        role="menuitem"
        className="np-mitem plan-menu-item"
        onClick={() => { onClose(); onPickPayg(true) }}
      >
        <span className="tx">
          <b>按量付费</b>
          <span>不算进任何订阅</span>
        </span>
      </button>
      {row.reason === 'payg' && (
        <button
          type="button"
          role="menuitem"
          className="np-mitem plan-menu-item"
          onClick={() => { onClose(); onPickPayg(false) }}
        >
          <span className="tx">
            <b>改回没归属</b>
            <span>重新算进没算进订阅的用量</span>
          </span>
        </button>
      )}
      <div className="np-msep" />
      <button
        type="button"
        role="menuitem"
        className="np-mitem plan-menu-item"
        onClick={() => { onClose(); onOpenAdd(row) }}
      >
        <span className="tx">
          <b>添加订阅…</b>
        </span>
      </button>
    </div>
  )
}

/** @param {{data: object|null, error?: boolean, plans: Array<object>, onAssign: Function, onPayg: Function, onOpenAdd: Function}} props @returns {JSX.Element|null} */
export default function UnassignedList({ data, error = false, plans, onAssign, onPayg, onOpenAdd }) {
  const [openKey, setOpenKey] = useState(null)
  if (!data && !error) return null
  const rows = [...(data?.unassigned || []), ...(data?.ambiguous || [])]
  const failedSources = data?.failedSources || []
  if (!rows.length && !failedSources.length && !error) return null
  return (
    <section className="plan-unassigned-section" data-testid="plan-unassigned-section">
      <div className="np-glabel plan-glabel">
        <span>没算进订阅的用量</span>
        <span className="cnt">本月</span>
      </div>
      <div className="np-card np-card--form plan-unassigned-card" data-testid="plan-unassigned-card">
        {error && <div className="np-empty plan-unassigned-note">读取失败，稍后会自动再试</div>}
        {failedSources.length > 0 && (
          <div className="np-empty plan-unassigned-note">
            有 {failedSources.map((id) => channelLabel({ source: id, provider: '' }).split(' · ')[0]).join('、')} 的记录这次没读出来，数字可能偏少。
          </div>
        )}
        {rows.map((row) => {
          const key = `${row.channel}:${row.reason || ''}:${row.source}:${row.provider || ''}`
          const open = openKey === key
          return (
            <div className="np-row plan-unassigned-row" key={key} data-testid="plan-unassigned-row" data-reason={row.reason || ''}>
              <div className="lf">
                <div className="lb" title={channelLabel(row)}>{channelLabel(row)}</div>
                <div className={`ds${isAmbiguousReason(row) ? ' warn' : ''}`}>{reasonText(row)}</div>
              </div>
              <span className="plan-unassigned-acts">
                <span className="plan-amt" title={(row.models || []).map((m) => m.name).join('，')}>
                  {formatToken(row.tokens)}
                  <span> · 约值 {formatUsdAmount(row.total)}</span>
                </span>
                <span className="plan-assign-anchor">
                  <Button
                    size="sm"
                    className="plan-assign-button"
                    aria-haspopup="menu"
                    aria-expanded={open}
                    onClick={() => setOpenKey(open ? null : key)}
                  >
                    {row.reason === 'payg' ? '按量付费 ▾' : '归到…'}
                  </Button>
                  {open && (
                    <AssignMenu
                      plans={plans}
                      row={row}
                      onPickPlan={(plan) => onAssign(plan, row)}
                      onPickPayg={(payg) => onPayg(row, payg)}
                      onOpenAdd={(target) => onOpenAdd(target)}
                      onClose={() => setOpenKey(null)}
                    />
                  )}
                </span>
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}