/** Selected-day model shares, capped at six models plus a conserved remainder; 3.0.0 起可切「按工具」并显示折合 API 费用. @module pages/usage/components/DayDetail */
import { useState } from 'react'
import DayRing from './DayRing'
import SegmentedControl from '../../../components/SegmentedControl/SegmentedControl'
import { formatToken, getGoalStatus, getModelRows, getSourceRows } from '../calendarUtils'
import { calculateCosts, formatCost } from '../../../store/costCalculator'

/** @param {object} models 当天按模型的 Token @param {string} date 北京日期（按当天生效价算） @returns {number|null} 折合美元；一个都没价格时为 null */
export function dayCost(models, date) {
  return calculateCosts(Object.entries(models || {}).map(([name, v]) => ({ name, ...v })), date).totalCost
}

/** @param {object} props @returns {JSX.Element|null} */
export default function DayDetail({ date, day, today, target }) {
  const [view, setView] = useState('model')
  if (!day || day.status !== 'ready') return null
  const status = getGoalStatus(day.total, target),
    rows = view === 'source' && day.sources ? getSourceRows(day.sources) : getModelRows(day.models)
  const cost = dayCost(day.models, date)
  return (
    <section className="uc-card np-card uc-detail" data-testid="day-detail" aria-label="选中日模型构成">
      {target > 0 && day.total > 0 && <DayRing total={day.total} target={target} size={64} showPercent />}
      <div className="uc-detail-content">
        <div className="uc-detail-heading">
          <b>
            {date.slice(5)}
            {date === today ? ' · 今天' : ''}
          </b>
          <strong>{formatToken(day.total)}</strong>
          {cost !== null && <span title="按价格表折合的 API 费用（美元）">折合 {formatCost(cost)}</span>}
          {target > 0 && day.total > 0 && (
            <>
              <span>目标 {formatToken(target)}</span>
              <span
                className={`uc-status np-tag np-tag--${{ under: 'blue', done: 'green', over: 'purple' }[status.tier]} uc-${status.tier}`}
              >
                {status.label}
              </span>
            </>
          )}
          {day.sources && (
            <span className="uc-detail-switch">
              <SegmentedControl
                ariaLabel="看法"
                value={view}
                onChange={setView}
                options={[
                  { value: 'model', label: '按模型' },
                  { value: 'source', label: '按工具' },
                ]}
              />
            </span>
          )}
        </div>
        {rows.map((row, i) => (
          <div className={`uc-model-row np-meter ${row.other ? 'uc-other' : ''}`} key={row.name}>
            <span className="uc-model-name" title={row.name}>
              {row.name}
            </span>
            <span className="uc-model-bar np-meter-bar">
              <i
                style={{
                  width: `${day.total ? (row.total / day.total) * 100 : 0}%`,
                  opacity: [1, 0.72, 0.5, 0.34, 0.26, 0.2, 0.15][i],
                }}
              />
            </span>
            <b>{formatToken(row.total)}</b>
            <span>{Math.round((row.total / day.total) * 100)}%</span>
          </div>
        ))}
      </div>
    </section>
  )
}
