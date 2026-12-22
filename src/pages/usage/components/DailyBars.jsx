/** 31-ish equal day columns with stacked tool bars, month navigation, legend and month totals. @module pages/usage/components/DailyBars */
import Button from '../../../components/Button/Button'
import { formatToken, getMonthDays, shiftMonth, worthText } from '../calendarUtils'
import { dateLabel, daySourceSegments, formatUsd, legendSources, sourceColor, sourceName } from '../usageView'

const AXIS_LABELS = new Set([1, 5, 10, 15, 20, 25, 31])

/** @param {object} props progress：整月还在算时已经算了几天 @returns {JSX.Element} */
export default function DailyBars({ month, today, days, data, loading, progress = null, selected, summary, onSelect, onMonthChange }) {
  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5))
  const dayCount = getMonthDays(month)
  const earliest = data?.earliestDate
  const currentToday = today || data?.today || ''
  const gridStyle = { gridTemplateColumns: `repeat(${dayCount}, minmax(0, 1fr))` }

  const items = Array.from({ length: dayCount }, (_, index) => {
    const dayNumber = index + 1
    const key = `${month}-${String(dayNumber).padStart(2, '0')}`
    const day = (days || {})[key]
    const total = Number(day?.total) || 0
    const segments = daySourceSegments(day)
    return { key, dayNumber, day, total, segments, future: loading || key > currentToday }
  })
  const maxTotal = items.reduce((max, item) => (item.future ? max : Math.max(max, item.total)), 0)
  const legendIds = loading ? [] : legendSources(summary.usedSources)
  const isCounting = loading && progress?.processedDays < progress?.totalDays

  return (
    <section className="uc-card np-card uc-daily" data-testid="daily-bars" aria-label="每天用量">
      <div className="uc-card-hd">
        <b className="uc-card-title">每天</b>
        <span className="uc-monthnav">
          <Button
            variant="secondary"
            size="sm"
            className="uc-nav"
            aria-label="上个月"
            disabled={!earliest || month <= earliest.slice(0, 7)}
            onClick={() => onMonthChange(shiftMonth(month, -1))}
          >
            ‹
          </Button>
          <span className="uc-month-label">{year} 年 {monthNumber} 月</span>
          <Button
            variant="secondary"
            size="sm"
            className="uc-nav"
            aria-label="下个月"
            disabled={!currentToday || month >= currentToday.slice(0, 7)}
            onClick={() => onMonthChange(shiftMonth(month, 1))}
          >
            ›
          </Button>
        </span>
      </div>
      <div className="uc-bars" style={gridStyle} role="group" aria-label={`${monthNumber} 月每天用量`}>
        {items.map((item) => {
          if (item.future) return <span className="uc-bar uc-bar--future" key={item.key} aria-hidden="true" />
          const segmentTotal = item.segments.reduce((sum, segment) => sum + segment.total, 0)
          const height = maxTotal > 0 && item.total > 0 ? Math.max(3, (item.total / maxTotal) * 100) : 0
          return (
            <button
              type="button"
              className={`uc-bar${selected === item.key ? ' uc-bar--on' : ''}`}
              key={item.key}
              data-date={item.key}
              aria-label={`${item.key} ${dateLabel(item.key)} ${formatToken(item.total)}`}
              aria-pressed={selected === item.key}
              onClick={() => onSelect(item.key)}
            >
              {item.segments.length > 0 && (
                <span className="uc-bar-stk" style={{ height: `${height}%` }}>
                  {item.segments.map((segment) => (
                    <i
                      key={segment.id}
                      style={{
                        height: `${segmentTotal > 0 ? (segment.total / segmentTotal) * 100 : 0}%`,
                        background: segment.color,
                      }}
                    />
                  ))}
                </span>
              )}
            </button>
          )
        })}
      </div>
      <div className="uc-axis" style={gridStyle} aria-hidden="true">
        {items.map((item) => (
          <span key={item.key}>{AXIS_LABELS.has(item.dayNumber) ? item.dayNumber : ''}</span>
        ))}
      </div>
      <div className="uc-bars-foot">
        <div className="uc-legend" data-testid="month-legend">
          {legendIds.map((id) => (
            <span key={id} style={{ '--mc': sourceColor(id) }} title={sourceName(id)}>
              {sourceName(id)}
            </span>
          ))}
        </div>
        {isCounting ? (
          <span className="uc-total" data-testid="month-progress">
            正在统计 {monthNumber} 月：已算 <b>{progress.processedDays}</b> / {progress.totalDays} 天
          </span>
        ) : loading ? (
          <span className="uc-sk uc-total-sk np-sk np-sk--pulse" data-testid="month-total-skeleton" aria-hidden="true" />
        ) : (
          <span className="uc-total" data-testid="month-total">
            本月 <b>{formatToken(summary.total)}</b> · {worthText('')}<b>{summary.total > 0 && !summary.hasCost ? '—' : formatUsd(summary.cost)}</b>
          </span>
        )}
      </div>
    </section>
  )
}

