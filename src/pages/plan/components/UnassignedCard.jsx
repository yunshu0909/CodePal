/**
 * 「未归套餐」卡：本月没归到任何套餐的用量（按量付费的那部分），和分不清归哪张卡的「待确认」，按渠道列出折合 API 费用。
 * - 每一行可以「归到」某张卡：给那张卡加一条这个渠道（工具 + 供应商）的规则。
 * - 价格表是美元，这里统一显示美元。
 * @module pages/plan/UnassignedCard
 */
import React, { useEffect, useState } from 'react'
import { formatMoney } from '../planPresentation'
import { formatToken } from '../../usage/calendarUtils'
import { providerLabel, sourceLabel } from '../channels'

/** @param {number|null} v 美元 @returns {string} 小额保留两位小数，免得都显示成 $0 */
const usd = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 10 ? '$' + v.toFixed(2) : formatMoney(v, 'USD'))

/** @returns {{start: string, end: string, label: string}} 本月（北京时间） */
function thisMonth() {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const [y, m] = today.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return { start: `${y}-${String(m).padStart(2, '0')}-01`, end: next, label: `${m} 月` }
}

/** @param {{rows: Array<object>, plans: Array<object>, onAssign: Function, tone: string}} props @returns {JSX.Element} */
function Rows({ rows, plans, onAssign, tone }) {
  return rows.map((row) => (
    <div className={`plan-mrow plan-unassigned-row ${tone}`} key={row.channel} data-testid="plan-unassigned-row">
      <span className="plan-nm" title={row.models.map((m) => m.name).join('，')}>
        {sourceLabel(row.source)} · {providerLabel(row.provider)}
      </span>
      <span className="plan-unassigned-tokens">{formatToken(row.tokens)}</span>
      <span className="plan-v">{usd(row.total)}{row.missingCount ? ` · ${row.missingCount} 个缺价` : ''}</span>
      {plans.length > 0 && (
        <select
          className="plan-assign"
          aria-label={`把 ${sourceLabel(row.source)} · ${providerLabel(row.provider)} 归到`}
          value=""
          onChange={(e) => e.target.value && onAssign(e.target.value, { source: row.source, ...(row.provider !== 'unknown' ? { provider: row.provider } : {}) })}
        >
          <option value="">归到…</option>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      )}
    </div>
  ))
}

/** @param {{plans: Array<object>, revision: number, onAssign: Function}} props @returns {JSX.Element|null} */
export default function UnassignedCard({ plans, revision, onAssign }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let alive = true
    const month = thisMonth()
    const api = window.electronAPI
    if (!api?.queryUnassignedUsage) return undefined
    const read = () =>
      Promise.resolve(api.queryUnassignedUsage({ start: month.start, end: month.end }))
        .then((r) => {
          if (!alive) return
          if (r?.success) {
            setData(r.data)
            setError(false)
          } else setError(true)
        })
        .catch(() => alive && setError(true))
    void read()
    const remove = api.onUsageStatisticsChanged?.(() => void read())
    return () => {
      alive = false
      if (typeof remove === 'function') remove()
    }
  }, [revision, plans.length])
  const month = thisMonth()
  if (!data && !error) return null
  const total = (rows) => rows.reduce((s, r) => s + (r.total || 0), 0)
  return (
    <section className="plan-card np-card plan-unassigned" data-testid="plan-unassigned-card">
      <div className="plan-hd">
        <b>未归套餐 · {month.label}</b>
        <span className="plan-type">{data ? `按量折合 ${usd(total(data.unassigned))}` : ''}</span>
      </div>
      {error && <div className="plan-empty">读取失败，稍后会自动再试</div>}
      {data && (
        <>
          {data.failedSources?.length > 0 && <div className="plan-note">有 {data.failedSources.map(sourceLabel).join('、')} 的记录这次没读出来，数字可能偏少。</div>}
          {data.unassigned.length === 0 && data.ambiguous.length === 0 ? (
            <div className="plan-empty">{data.pending ? '正在统计…' : '本月的用量都归到套餐里了'}</div>
          ) : (
            <div className="plan-models" data-testid="plan-unassigned-list">
              <Rows rows={data.unassigned} plans={plans} onAssign={onAssign} tone="" />
              {data.ambiguous.length > 0 && (
                <>
                  <div className="plan-pop-lab" title="同一条渠道两张卡都想要，或者 CodePal 后台调用分不清走的是套餐还是按量">待确认</div>
                  <Rows rows={data.ambiguous} plans={plans} onAssign={onAssign} tone="plan-ambiguous" />
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
