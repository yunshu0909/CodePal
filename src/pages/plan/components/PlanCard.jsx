/**
 * 订阅卡（3.0.1 D4，P-01～P-06）：名字 + 标签 + 改价格/填订阅费，本期倍数、回本天数、往期细柱。
 * - 往期数据走 planHistory；旧主进程没有 planHistory 时用账本 + queryPlan 兜底。
 * - 点往期柱把大数和副行换成那一期；选中只在本页里保留，切页回到本期。
 * @module pages/plan/components/PlanCard
 */
import React, { useCallback, useState } from 'react'
import Button from '../../../components/Button/Button'
import usePlanHistory from '../usePlanHistory'
import { summarizePlanUsage, failedSourcesForPlan } from '../usePlanMonthUsage'
import { formatToken } from '../../usage/calendarUtils'
import {
  buildPlanView, cycleMonthLabel, failedLineText, fallbackCycles, formatMultiplier, formatRange, hasFeePlan, monthDay, noFeePeriod
} from '../planPresentation'
import PlanPricePopover from './PlanPricePopover'
import MissingPricePopover from './MissingPricePopover'

const makeOperationId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`

/** @param {object} props @returns {JSX.Element} */
export default function PlanCard({
  planId,
  name = planId,
  plan,
  metadata,
  today,
  usage,
  loading = false,
  error = null,
  acting = false,
  onSave,
  onAction,
  currency = 'USD',
  templateId = planId,
  catalogPlan = null,
  revision = 0,
  statsRevision = 0,
  priceRevision = 0,
  monthUsage = null,
  onPriceSaved = null,
}) {
  const history = usePlanHistory(planId, { version: plan?.version, revision, statsRevision, priceRevision })
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [priceOpen, setPriceOpen] = useState(false)
  const [missingOpen, setMissingOpen] = useState(false)
  const closePrice = useCallback(() => setPriceOpen(false), [])
  const closeMissing = useCallback(() => setMissingOpen(false), [])
  const handlePriceSaved = useCallback(() => {
    if (onPriceSaved) onPriceSaved()
    else void history.refetch?.()
  }, [onPriceSaved, history])

  const planCycles = Array.isArray(plan?.cycles) ? plan.cycles : []
  const routes = Array.isArray(catalogPlan?.routes) ? catalogPlan.routes : []
  let cycles
  if (history.supported && history.cycles !== null) cycles = history.cycles
  else if (history.supported && !history.error) cycles = null
  else cycles = fallbackCycles(plan, usage, currency)

  const period = noFeePeriod(plan, metadata, today)
  const feePlan = hasFeePlan(plan)
  const monthState = monthUsage && typeof monthUsage === 'object' && monthUsage.current ? monthUsage : null
  const currentMonth = monthState?.current?.month || today.slice(0, 7)
  const needsPreviousMonth = !feePlan && period.start.slice(0, 7) < currentMonth
  const currentStatus = monthState?.current?.status || 'idle'
  const previousStatus = monthState?.previous?.status || 'idle'
  const currentCalendar = currentStatus === 'ok' ? monthState.current.data : null
  const previousCalendar = needsPreviousMonth && previousStatus === 'ok' ? monthState.previous.data : null
  const monthCalendar = currentCalendar
    ? {
        ...currentCalendar,
        days: {
          ...(previousCalendar?.days && typeof previousCalendar.days === 'object' ? previousCalendar.days : {}),
          ...(currentCalendar.days && typeof currentCalendar.days === 'object' ? currentCalendar.days : {}),
        },
      }
    : null
  const monthFailedSources = !feePlan && monthCalendar
    ? failedSourcesForPlan(monthCalendar, { ...plan, routes }, period.start, today)
    : []
  const monthObserved = currentStatus !== 'idle'
  const neededFailed = currentStatus === 'error' || (needsPreviousMonth && previousStatus === 'error')
  const neededLoading = currentStatus === 'loading' || (needsPreviousMonth && previousStatus === 'loading')
  const monthReadFailed =
    !feePlan &&
    monthObserved &&
    (neededFailed ||
      monthFailedSources.length > 0 ||
      (!neededLoading && (!currentCalendar || (needsPreviousMonth && !previousCalendar))))
  const monthLoading = !feePlan && monthObserved && !monthReadFailed && (neededLoading || !currentCalendar)
  const monthSummary = monthCalendar && !monthReadFailed
    ? summarizePlanUsage(monthCalendar, { ...plan, routes }, period.start, today)
    : { tokens: 0, cost: 0 }
  const monthFailLine = monthFailedSources.length ? failedLineText(monthFailedSources) : '本期用量读不出，稍后再试'
  const refreshMonthUsage = monthState?.refresh

  const view = buildPlanView({
    plan,
    cycles: cycles || [],
    searching: history.searching,
    selectedIndex,
    today,
    metadata,
    currency,
    monthUsage: monthSummary,
    monthFailed: monthReadFailed,
    formatToken,
  })
  const pending = Boolean(loading || (cycles === null && view.hasFee))
  // 账本还没读到：填没填过还不知道，标签和按钮先空着位置，不能说成「没填订阅费」
  const unread = loading && !view.hasFee
  const selected = view.selected
  const missingModels = selected?.missingModels || []

  const retry = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    const day = today || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
    try {
      if (typeof api?.aggregateUsageCalendar === 'function') {
        await api.aggregateUsageCalendar({ month: day.slice(0, 7), retryDate: day })
      }
    } catch {}
    if (monthReadFailed && typeof refreshMonthUsage === 'function') refreshMonthUsage()
    await history.refetch?.()
  }, [today, history, monthReadFailed, refreshMonthUsage])

  const priceButton = (
    <span className="plan-price-anchor">
      <Button size="sm" onClick={() => setPriceOpen((old) => !old)}>{view.buttonLabel}</Button>
      {priceOpen && (
        <PlanPricePopover
          name={name}
          plan={plan}
          metadata={metadata}
          currency={currency}
          routes={routes}
          onSave={(settings) => onSave?.(settings, makeOperationId())}
          onClose={closePrice}
        />
      )}
    </span>
  )

  const missingRow = (
    <div className="np-hstack plan-missing-row">
      <span className="np-st warn plan-missing-st"><i />{view.missingText}</span>
      <span className="plan-price-anchor">
        <Button variant="ghost" size="sm" className="np-btn-text plan-fill-price" onClick={() => setMissingOpen((old) => !old)}>
          补价格
        </Button>
        {missingOpen && (
          <MissingPricePopover
            models={missingModels}
            onSaved={handlePriceSaved}
            onClose={closeMissing}
          />
        )}
      </span>
    </div>
  )

  const periodNav = (
    <>
      {view.rangeText && <span className="plan-when">{view.rangeText}</span>}
      {!view.isCurrent && (
        <Button variant="ghost" size="sm" className="np-btn-text plan-back" onClick={() => setSelectedIndex(-1)}>
          回到本期
        </Button>
      )}
    </>
  )

  return (
    <section
      className={`np-card plan-card${view.state === 'paused' ? ' plan-paused' : ''}${pending ? ' plan-sk' : ''}`}
      data-testid="plan-card"
      data-plan-id={planId}
    >
      <div className="np-card-hd plan-card-hd" data-testid="plan-card-header">
        <b className="np-card-title plan-card-title">
          <span className={`plan-app plan-app-${templateId}`}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="4" width="11" height="8" rx="1.5" />
              <path d="M2.5 7h11" />
            </svg>
          </span>
          <span className="plan-name" title={name}>{name}</span>
        </b>
        <span className="np-card-acts plan-card-acts" style={unread ? { visibility: 'hidden' } : undefined}>
          {view.tag && (
            <span className={`np-tag np-tag--${view.tag.tone} plan-tag`} data-testid="plan-card-tag">
              {view.tag.text}
            </span>
          )}
          {priceButton}
        </span>
      </div>

      {pending ? (
        <div data-testid="plan-card-number-region">
          <div className="plan-hero-row">
            <span className="np-sk np-sk--pulse plan-sk-hero" style={{ width: 120, height: 40 }} />
          </div>
          <div className="np-sub plan-sub">正在统计这期用量</div>
        </div>
      ) : (
        <>
          <div data-testid="plan-card-number-region">
            {view.selectedFail || monthReadFailed ? (
              <>
                <div className="plan-hero-row">
                  <span className="np-hero-num plan-hero na">—</span>
                  {periodNav}
                </div>
                <div className="np-errline plan-errline">
                  <span>{view.selectedFail ? view.failLines[0] : monthFailLine}</span>
                  <Button size="sm" onClick={() => void retry()}>重试</Button>
                </div>
                {view.selectedFail && view.failLines.slice(1).map((line) => (
                  <div className="np-errline plan-errline" key={line}><span>{line}</span></div>
                ))}
              </>
            ) : view.pending ? (
              <>
                <div className="plan-hero-row">
                  <span className="np-hero-num plan-hero na plan-pending-hero">统计中</span>
                  {periodNav}
                </div>
                <div className="np-sub plan-sub plan-pending-sub">这期还在统计，稍后自动更新</div>
              </>
            ) : !view.hasFee ? (
              <>
                <div className="np-hero-na plan-hero-na">还没填订阅费</div>
                {monthLoading ? (
                  <div className="np-hero-hint plan-hero-hint plan-month-loading" aria-label="本月用量统计中">
                    <span className="np-sk np-sk--pulse plan-month-sk" style={{ width: 240 }} />
                  </div>
                ) : (
                  <div className="np-hero-hint plan-hero-hint">{view.noFeeHint}</div>
                )}
              </>
            ) : view.fullMissing ? (
              <>
                <div className="plan-hero-row">
                  <span className="np-hero-num plan-hero na">—</span>
                  {periodNav}
                </div>
                <div className="np-sub plan-sub plan-missing-sub">算不出这期的比例</div>
                <div className="np-hero-hint plan-hero-hint">
                  这期用的 {missingModels.join('、')} 没有 API 价；补上以后显示值回几倍
                </div>
                {missingRow}
              </>
            ) : (
              <>
                <div className="plan-hero-row">
                  <span className={`np-hero-num plan-hero${selected?.multiplier === null || selected?.multiplier === undefined ? ' na' : ''}${view.expired ? ' plan-dead' : ''}`}>
                    {`${view.heroPrefix}${view.multiplierText}`}
                  </span>
                  {periodNav}
                </div>
                <div className="np-sub plan-sub">
                  {view.expired ? (
                    <span className="plan-lifecycle-sub">这期续了吗？</span>
                  ) : view.paused ? (
                    <span className="plan-lifecycle-sub">已停 · 最后一期结果</span>
                  ) : (
                    <>
                      {view.breaker && (
                        <span className={view.breaker.tone === 'green' ? 'plan-ok' : 'plan-warn'}>{view.breaker.text}</span>
                      )}
                      {view.breaker && ' · '}
                      <span className="plan-fee-text">{view.feeText}</span>
                    </>
                  )}
                </div>
                {view.partialMissing && missingRow}
              </>
            )}
          </div>

          {view.list.length > 1 && (
            <div
              className="plan-pstrip"
              data-testid="plan-past-bars"
              style={{ gridTemplateColumns: `repeat(${view.list.length}, minmax(0, 1fr))` }}
            >
              {view.list.map((cycle, index) => {
                const numeric = typeof cycle.multiplier === 'number' && Number.isFinite(cycle.multiplier) ? cycle.multiplier : 0
                const max = Math.max(...view.list.map((c) => (typeof c.multiplier === 'number' && Number.isFinite(c.multiplier) ? c.multiplier : 0)), 0) || 1
                const height = Math.max(4, Math.round((numeric / max) * 32))
                const on = index === view.selectedIndex
                const under = typeof cycle.multiplier === 'number' && Number.isFinite(cycle.multiplier) && cycle.multiplier < 1
                const label = cycleMonthLabel(cycle, index === view.list.length - 1)
                const pvText = cycle.pending === true ? '…' : formatMultiplier(cycle.multiplier)
                return (
                  <button
                    type="button"
                    key={cycle.id || `${cycle.start}:${cycle.end}:${index}`}
                    className={`plan-pbar${on ? ' on' : ''}${under ? ' under' : ''}`}
                    data-testid="plan-past-bar"
                    data-cycle-id={cycle.id}
                    aria-pressed={on}
                    aria-label={`${label} ${formatRange(cycle.start, cycle.end)} ${pvText}`}
                    title={formatRange(cycle.start, cycle.end)}
                    onClick={() => setSelectedIndex(index)}
                  >
                    <span className="plan-pv">{pvText}</span>
                    <span className="plan-pb"><i style={{ height }} /></span>
                    <span className="plan-pl">{label}</span>
                  </button>
                )
              })}
            </div>
          )}

          {view.pastPending && <div className="plan-note" data-testid="plan-past-pending">{view.pastPending}</div>}

          {view.expired && !view.selectedFail && !view.fullMissing && !view.pending && (
            <>
              <div className="plan-actions">
                <Button variant="primary" size="sm" disabled={acting} onClick={() => onAction?.('renew')}>续了一期</Button>
                <Button size="sm" disabled={acting} onClick={() => onAction?.('stop')}>不续了</Button>
              </div>
              <div className="plan-note">
                没勾自动续费，到期后停下来确认一次。续了一期：新周期从 {monthDay(view.current?.end)} 起算，不从今天。
              </div>
            </>
          )}
          {view.paused && !view.selectedFail && !view.fullMissing && !view.pending && (
            <div className="plan-actions">
              <Button size="sm" disabled={acting} onClick={() => onAction?.('restart')}>重新开始，从今天起算</Button>
            </div>
          )}
        </>
      )}
      {loading && !pending && <span hidden data-testid="plan-card-legacy-loading" />}
      {error && !pending && null}
    </section>
  )
}