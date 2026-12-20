/** Usage monitor page: today headline, daily stacked bars and month composition. @module pages/UsageMonitorPage */
import { useState } from 'react'
import PageShell from '../components/PageShell'
import Button from '../components/Button/Button'
import useUsageCalendarData from './usage/useUsageCalendarData'
import TodayCard from './usage/components/TodayCard'
import DailyBars from './usage/components/DailyBars'
import MonthMix from './usage/components/MonthMix'
import { summarizeMonth, SUPPORTED_TOOLS } from './usage/usageView'
import './usage/calendar.css'

/** @returns {JSX.Element} */
function EmptyState() {
  return (
    <section className="uc-card np-card uc-empty" data-testid="usage-empty">
      <div className="uc-unavail">
        <span className="np-ic uc-empty-ic" style={{ '--c': 'var(--ic-gray)' }}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 13V8M8 13V3M13 13V6" />
          </svg>
        </span>
        <b>本机还没有 AI 编程记录</b>
        <p>用过 {SUPPORTED_TOOLS.join('、')} 以后，这里自动出数</p>
      </div>
    </section>
  )
}

/** @param {{isActive?:boolean}} props @returns {JSX.Element} */
export default function UsageMonitorPage({ isActive = true }) {
  const calendar = useUsageCalendarData(isActive)
  const [, setPricingRevision] = useState(0)
  const { data, loading, error, month, today, selected, setMonth, setSelected, retry } = calendar
  const days = data?.days || {}
  const summary = summarizeMonth(days)
  const activeDate = selected || today
  const showEmpty =
    !loading && !error && !data?.earliestDate && !Object.values(days).some((day) => day?.status === 'ready')

  const goToday = () => {
    setSelected(today)
    if (today && month !== today.slice(0, 7)) setMonth(today.slice(0, 7))
  }
  const selectDay = (key) => {
    if (key === selected && key !== today) goToday()
    else setSelected(key)
  }

  return (
    <PageShell title="用量监测" native className="uc-page">
      <div className="uc-body np-scroll">
        {error && (
          <div className="uc-error" role="alert">
            {error}
            <Button size="sm" onClick={() => retry()}>重试</Button>
          </div>
        )}
        {showEmpty ? (
          <EmptyState />
        ) : (
          <div className="uc-cards">
            <TodayCard
              dateKey={activeDate}
              today={today}
              day={days[activeDate]}
              days={days}
              data={data}
              loading={loading}
              minRows={summary.maxRows}
              onToday={goToday}
              onRetry={() => retry(activeDate)}
              onPricingSaved={() => setPricingRevision((value) => value + 1)}
            />
            <DailyBars
              month={month}
              today={today}
              days={days}
              data={data}
              loading={loading}
              selected={selected}
              summary={summary}
              onSelect={selectDay}
              onMonthChange={setMonth}
            />
            {!loading && <MonthMix summary={summary} />}
          </div>
        )}
      </div>
    </PageShell>
  )
}