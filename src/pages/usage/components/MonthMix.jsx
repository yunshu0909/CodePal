/** Month composition card with tool/model switch and explicit missing-price rows. @module pages/usage/components/MonthMix */
import { useState } from 'react'
import SegmentedControl from '../../../components/SegmentedControl/SegmentedControl'
import { formatToken, getMonthDays } from '../calendarUtils'
import { modelMixRows, toolMixRows } from '../usageView'

/** @param {{summary: object, month: string, today: string}} props @returns {JSX.Element} */
export default function MonthMix({ summary, month, today }) {
  const [mode, setMode] = useState('tool')
  const rows = mode === 'tool' ? toolMixRows(summary) : modelMixRows(summary)
  const monthPart = month.slice(5)
  const rangeText = month < today.slice(0, 7) ? `${monthPart}.01–${monthPart}.${getMonthDays(month)}` : `${monthPart}.01 起`
  const maxTotal = rows.reduce((max, row) => (row.other ? max : Math.max(max, row.total)), 0)

  return (
    <section className="uc-card np-card uc-mix" data-testid="month-mix" aria-label="本月构成">
      <div className="uc-card-hd">
        <b className="uc-card-title">
          本月构成
          <span className="uc-daydate">{rangeText}</span>
        </b>
        <SegmentedControl
          ariaLabel="本月构成看工具还是看模型"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'tool', label: '按工具' },
            { value: 'model', label: '按模型' },
          ]}
        />
      </div>
      {rows.length === 0 ? (
        <div className="uc-empty-line">本月没有记录</div>
      ) : (
        <div className="uc-mix-rows">
          {rows.map((row) => (
            <div
              className={`uc-mrow uc-mrow--mix${row.other ? ' uc-mrow--other' : ''}${row.missing ? ' uc-mrow--missing' : ''}`}
              style={{ '--mc': row.styleColor }}
              key={row.key}
              data-testid="mix-row"
              data-missing={row.missing ? 'true' : undefined}
            >
              <span className="uc-mrow-name" title={row.name}>{row.name}</span>
              <span className="uc-mrow-bar np-meter-bar" aria-hidden="true">
                <i style={{ width: `${maxTotal > 0 ? Math.min(100, (row.total / maxTotal) * 100) : 0}%` }} />
              </span>
              <span className="uc-mrow-val">{formatToken(row.total)}</span>
              <span className="uc-mrow-cost">{row.costText}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}