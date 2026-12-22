/** Today (or selected day) headline card with tool rows, missing-price entry and retryable failures. @module pages/usage/components/TodayCard */
import { useCallback, useEffect, useState } from 'react'
import Button from '../../../components/Button/Button'
import PriceFillPopover from './PriceFillPopover'
import { formatToken, worthText } from '../calendarUtils'
import {
  beijingTime,
  dateLabel,
  dayCost,
  dayMissingModels,
  daySourceRows,
  failedReason,
  formatUsd,
  shiftDayKey,
  sourceName,
  weekdayLabel,
} from '../usageView'

/**
 * @param {object} props loading：这一天还没有数，出骨架；counting：这一天有了、整月还在算，没算到的日子写「还在算」
 * @returns {JSX.Element}
 */
export default function TodayCard({ dateKey, today, day, days, data, loading, counting = false, minRows, onToday, onRetry, onPricingSaved }) {
  const [fillOpen, setFillOpen] = useState(false)
  const closeFill = useCallback(() => setFillOpen(false), [])
  useEffect(() => {
    setFillOpen(false)
  }, [dateKey])

  const isToday = dateKey === today
  const dateText = dateLabel(dateKey)
  const title = isToday ? '今天' : dateText
  const grey = isToday
    ? `${dateText} ${weekdayLabel(dateKey)} · 截至 ${beijingTime(data?.generatedAt || day?.generatedAt)}`
    : weekdayLabel(dateKey)
  const total = Number(day?.total) || 0
  const failedDay = day?.status === 'failed'
  const dayCostValue = total > 0 ? dayCost(day, dateKey) : null
  const missing = dayMissingModels(day, dateKey)
  const failedSources = Array.isArray(day?.failedSources) ? day.failedSources : []
  const failedIds = new Set(failedSources.map((source) => source.id))
  const sourceRows = daySourceRows(day).filter((row) => !failedIds.has(row.id))
  const maxTotal = sourceRows.reduce((max, row) => Math.max(max, row.total), 0)
  const rowHeight = Math.max(1, loading || counting ? 3 : minRows || 1) * 22

  const previousKey = shiftDayKey(dateKey, -1)
  const previousDay = (days || {})[previousKey]
  const dayToken = (entry) => (entry?.status === 'failed' ? '—' : formatToken(Number(entry?.total) || 0))
  const weekBefore = Array.from({ length: 7 }, (_, index) => (days || {})[shiftDayKey(dateKey, index - 7)])
  const weekCounting = counting && weekBefore.some((entry) => !entry)
  const recent = weekBefore
    .filter((entry) => entry?.status === 'ready' && (Number(entry.total) || 0) > 0)
  const average7 = recent.length
    ? recent.reduce((sum, entry) => sum + (Number(entry.total) || 0), 0) / recent.length
    : 0

  const parts = []
  if (failedDay) {
    // 整天读失败时主角写「—」，不把 0 当成没有用量
  } else if (total > 0) {
    parts.push(worthText(dayCostValue === null ? '—' : formatUsd(dayCostValue)))
  } else {
    parts.push(isToday ? '今天还没有用量' : '这天没有用量')
  }
  if (isToday && counting && !previousDay) {
    parts.push('昨天、近 7 天日均还在算')
  } else if (isToday) {
    parts.push(`昨天 ${dayToken(previousDay)}`)
    parts.push(weekCounting ? '近 7 天日均还在算' : `近 7 天日均 ${formatToken(average7)}`)
  } else if (previousDay) {
    parts.push(`前一天 ${dayToken(previousDay)}`)
  }
  if (failedSources.length) parts.push(`不含读不出的 ${failedSources.map((source) => sourceName(source.id)).join('、')}`)

  return (
    <section className="uc-card np-card uc-today" data-testid="today-card" aria-label={isToday ? '今天用量' : `${dateText}用量`}>
      <div className="uc-card-hd">
        <b className="uc-card-title">
          {title}
          <span className="uc-daydate">{grey}</span>
        </b>
        {!isToday && (
          <Button variant="ghost" size="sm" className="np-btn-text uc-text-btn" onClick={onToday}>
            回到今天
          </Button>
        )}
      </div>
      {loading ? (
        <>
          <div className="uc-today-main" data-testid="today-skeleton" aria-hidden="true">
            <span className="uc-sk uc-hero-sk np-sk np-sk--pulse" />
            <span className="uc-sk uc-sub-sk np-sk np-sk--pulse" />
          </div>
          <div className="uc-today-rows uc-today-rows--sk" style={{ minHeight: `${rowHeight}px` }} aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <div className="uc-mrow uc-today-row uc-mrow--sk" key={index}>
                <span className="uc-sk uc-sk-name np-sk np-sk--pulse" />
                <span className="uc-sk uc-sk-bar np-sk np-sk--pulse" />
                <span className="uc-sk uc-sk-val np-sk np-sk--pulse" />
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="uc-today-main">
            <div className={`np-hero-num uc-hero${failedDay ? ' na' : ''}`} data-testid="today-total">
              {failedDay ? '—' : formatToken(total)}
            </div>
            <div className="np-sub uc-sub" data-testid="today-sub">{parts.join(' · ')}</div>
            {missing.length > 0 && (
              <div className="uc-warn-row" data-testid="today-missing">
                <span className="np-st warn">
                  <i />
                  {missing.map((model) => model.name).join('、')} 没有 API 价，折合里没算
                </span>
                <span className="uc-pophost">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="np-btn-text uc-text-btn"
                    aria-haspopup="dialog"
                    aria-expanded={fillOpen}
                    onClick={() => setFillOpen((open) => !open)}
                  >
                    补价格
                  </Button>
                  {fillOpen && <PriceFillPopover models={missing} onClose={closeFill} onSaved={onPricingSaved} />}
                </span>
              </div>
            )}
          </div>
          <div className="uc-today-rows" style={{ minHeight: `${rowHeight}px` }} data-testid="today-rows">
            {sourceRows.map((row) => (
              <div className="uc-mrow uc-today-row" style={{ '--mc': row.color }} key={row.id}>
                <span className="uc-mrow-name" title={row.name}>{row.name}</span>
                <span className="uc-mrow-bar np-meter-bar" aria-hidden="true">
                  <i style={{ width: `${maxTotal > 0 ? (row.total / maxTotal) * 100 : 0}%` }} />
                </span>
                <span className="uc-mrow-val">{formatToken(row.total)}</span>
              </div>
            ))}
            {failedSources.map((source, index) => (
              <div className="uc-mrow uc-today-row uc-today-row--fail" style={{ '--mc': 'var(--fg-4)' }} key={`failed-${source.id}-${index}`}>
                <span className="uc-mrow-name" title={sourceName(source.id)}>{sourceName(source.id)}</span>
                <span className="uc-mrow-bar np-meter-bar" aria-hidden="true" />
                <span className="uc-mrow-val">—</span>
              </div>
            ))}
          </div>
          {failedSources.length > 0 && (
            <div className="uc-failbox" data-testid="day-failed">
              <div className="uc-fail-lines">
                {failedSources.map((source, index) => (
                  <div className="uc-errline" key={`${source.id}-${index}`}>
                    {`${sourceName(source.id)} 的记录读不出：${failedReason(source)}`}
                  </div>
                ))}
              </div>
              <Button size="sm" onClick={onRetry}>重试</Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}