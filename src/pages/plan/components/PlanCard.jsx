/** Original compact Plan card with independent source/lifecycle states, ended-cycle pricing and missing model prices. @module pages/plan/PlanCard */
import React, { useCallback, useState } from 'react'
import Button from '../../../components/Button/Button'
import { currencySymbol, describePlan, formatMoney, monthDay, usageInCurrency, visibleModels } from '../planPresentation'
import { routeLabel } from '../channels'
import ChannelPopover from './ChannelPopover'
import CycleNav from './CycleNav'
import CyclePricePopover from './CyclePricePopover'
import ModelPricePopover from './ModelPricePopover'
import PlanSettingsPopover from './PlanSettingsPopover'
const NAME = {
  claude: 'Claude Code',
  codex: 'Codex',
}
/** @param {object} props Committed snapshot and cycle result. @returns {JSX.Element} Design-replica card. */
export default function PlanCard({
  planId,
  name = NAME[planId],
  plan,
  metadata,
  today,
  cycle,
  usage,
  loading = false,
  error = null,
  acting = false,
  onSave,
  onAction,
  onNavigate,
  onSaveCyclePrice,
  onRefreshPrice,
  onSaveLocalPrice,
  onClearLocalPrice,
  currency = 'USD',
  templateId = planId,
  catalogPlan = null,
  keyHints = [],
  onSavePlan,
  onRemovePlan,
  currencyLocked = false,
}) {
  const [settings, setSettings] = useState(false)
  const [channels, setChannels] = useState(false)
  const closeChannels = useCallback(() => setChannels(false), [])
  // 人民币套餐：等价 API 费用按汇率换成人民币，和订阅费同币种比
  const money = (value) => formatMoney(value, currency)
  const shownUsage = usageInCurrency(usage, currency)
  // 同一时间只开一个模型价格弹层，按模型 key 记
  const [pricing, setPricing] = useState(null)
  const close = useCallback(() => setSettings(false), [])
  const closePricing = useCallback(() => setPricing(null), [])
  const view = describePlan({
    plan,
    cycle,
    usage: shownUsage,
    today,
    loading,
    error,
    currency,
  })
  const unset = view.state === 'unset'
  const rows = visibleModels(view.models, view.total)
  const history = view.state === 'history'
  const icon =
    templateId === 'claude' ? (
      <path d="M3 12 8 3l5 9M5 9h6" />
    ) : (
      templateId === 'codex' ? (
        <>
          <path d="M4 5l4-2 4 2v6l-4 2-4-2zM8 3v10M4 5l4 2 4-2" />
        </>
      ) : (
        <path d="M3 13h10M5 10.5V6M8 10.5V3.5M11 10.5V8" />
      )
    )
  const progressClass =
    view.state === 'expired'
      ? 'plan-dead'
      : view.state === 'history' || view.state === 'paused'
        ? 'plan-off'
        : view.warning
          ? 'plan-warn'
          : ''
  return (
    <section
      className={`plan-card np-card ${view.state === 'paused' ? 'plan-paused' : ''} ${loading && !unset ? 'plan-sk' : ''}`}
      data-testid="plan-card"
      data-plan-id={planId}
    >
      <div className="plan-hd" data-testid="plan-card-header">
        <b>
          <span className={`plan-app plan-app-${templateId}`}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {icon}
            </svg>
          </span>
          {name}
          {(templateId === 'claude' || templateId === 'codex') && <span className="plan-type">{metadata?.type || '未知'}</span>}
        </b>
        <span className="plan-hd-right">
          {catalogPlan && onSavePlan && (
            <span className="plan-channel-anchor">
              <Button variant="ghost" size="sm" className="plan-channel-button" aria-label={`${name} 的渠道`} onClick={() => setChannels((old) => !old)}>
                渠道 {catalogPlan.routes.length}
              </Button>
              {channels && (
                <ChannelPopover plan={catalogPlan} currencyLocked={currencyLocked} keyHints={keyHints} onSave={onSavePlan} onRemove={() => { setChannels(false); onRemovePlan?.() }} onClose={closeChannels} />
              )}
            </span>
          )}
          {view.badge && (
            <span
              className={`plan-tag np-tag ${view.state === 'expired' ? 'plan-dead np-tag--red' : view.warning ? 'plan-warn np-tag--orange' : 'plan-muted np-tag--gray'}`}
            >
              {view.badge}
            </span>
          )}
        </span>
      </div>
      {catalogPlan && (
        <div className="plan-channels" data-testid="plan-channels" title="这些渠道的用量算进这张卡">
          {catalogPlan.routes.length ? catalogPlan.routes.map(routeLabel).join('，') : '还没设渠道'}
        </div>
      )}
      <div className="plan-top" data-testid="plan-card-number-region">
        <div className="plan-xw">
          <span
            className={`plan-x ${view.bad && !loading ? 'plan-bad' : ''} ${unset || view.total === null ? 'plan-na' : ''}`}
          >
            {loading && !unset ? '00×' : view.multiplier}
          </span>
          {view.subtitle && (
            <span
              className={`plan-sub ${unset ? 'plan-link' : view.bad && ['active', 'history'].includes(view.state) && !loading ? 'plan-bad' : ''}`}
            >
              {view.subtitle}
            </span>
          )}
        </div>
        <table className="plan-kv" data-testid="plan-values">
          <tbody>
            <tr>
              <td>订阅费</td>
              <td className="plan-price">
                <Button
                  variant="ghost"
                  className={`plan-price-button ${unset ? 'plan-link' : ''}`}
                  aria-label={`${name} 订阅设置`}
                  onClick={() => setSettings((old) => !old)}
                >
                  {unset ? '设置' : loading ? currencySymbol(currency) + '00' : money(cycle.price)}
                </Button>
                {view.estimated && !loading && <span className="plan-est">推算</span>}
                {settings &&
                  (history ? (
                    <CyclePricePopover
                      currency={currency}
                      cycle={cycle}
                      onSave={(price) => onSaveCyclePrice(cycle.id, price)}
                      onClose={close}
                    />
                  ) : (
                    <PlanSettingsPopover
                      currency={currency}
                      planId={planId}
                      name={name}
                      plan={plan}
                      metadata={metadata}
                      today={today}
                      onSave={onSave}
                      onClose={close}
                    />
                  ))}
              </td>
            </tr>
            <tr>
              <td>等价 API</td>
              <td>
                <span>{loading && !unset ? currencySymbol(currency) + '0,000' : money(view.total)}</span>
              </td>
            </tr>
            {!unset && (
              <tr>
                <td>周期</td>
                <td>
                  {loading ? (
                    <>
                      <span className="plan-period-bar">
                        <i
                          style={{
                            width: '60%',
                          }}
                        />
                      </span>
                      <span>还剩 00 天</span>
                    </>
                  ) : (
                    <>
                      <CycleNav cycles={plan.cycles} cycle={cycle} onNavigate={onNavigate} />
                      {(!['expired', 'paused'].includes(view.state) || error) && (
                        <span className="plan-range">
                          {monthDay(cycle.start)} – {monthDay(cycle.end)}
                        </span>
                      )}
                      <span className="plan-period-bar">
                        <i
                          className={progressClass}
                          style={{
                            width: `${view.progress * 100}%`,
                          }}
                        />
                      </span>
                      <span className={`plan-left ${progressClass}`}>{view.remaining}</span>
                    </>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {view.state === 'expired' && (
        <>
          <div className="plan-actions">
            <Button
              variant="primary"
              size="sm"
              className="plan-action"
              disabled={acting}
              onClick={() => onAction('renew')}
            >
              续了一期
            </Button>
            <Button size="sm" className="plan-action" disabled={acting} onClick={() => onAction('stop')}>
              不续了
            </Button>
          </div>
          <div className="plan-note">
            没勾自动续费，到期后停下来确认一次。续了一期：新周期从 {monthDay(cycle.end)} 起算，不从今天。
          </div>
        </>
      )}
      {view.state === 'paused' && (
        <div className="plan-actions">
          <Button size="sm" className="plan-action" disabled={acting} onClick={() => onAction('restart')}>
            重新开始，从今天起算
          </Button>
        </div>
      )}
      {!unset &&
        (loading ? (
          <div className="plan-models" data-testid="plan-model-list">
            {[0.7, 0.4, 0.1].map((f, i) => (
              <div className="plan-mrow np-meter" key={i}>
                <span className="plan-nm">模型名</span>
                <span className="plan-model-bar np-meter-bar">
                  <i
                    style={{
                      width: `${f * 100}%`,
                    }}
                  />
                </span>
                <span className="plan-v">{currencySymbol(currency)}000</span>
              </div>
            ))}
          </div>
        ) : rows.length ? (
          <div className="plan-models" data-testid="plan-model-list">
            {rows.map((row, i) => (
              <div
                className={`plan-mrow np-meter plan-model-${row.other ? 'other' : i}`}
                data-testid="plan-model-row"
                key={row.name}
              >
                <span className="plan-nm" title={row.name}>
                  {row.name}
                  {row.own && <span className="plan-own">自填</span>}
                </span>
                <span className="plan-model-bar np-meter-bar">
                  <i
                    style={{
                      width: `${row.fraction * 100}%`,
                    }}
                  />
                </span>
                <span className="plan-v" data-testid={i === rows.length - 1 ? 'plan-model-list-last-row' : undefined}>
                  {!row.other && row.key && (row.cost === null || row.own) ? (
                    <>
                      <Button
                        variant="ghost"
                        className={`plan-price-button ${row.cost === null ? 'plan-link' : ''}`}
                        aria-label={`${row.name} 价格`}
                        onClick={() => setPricing((old) => (old === row.key ? null : row.key))}
                      >
                        {money(row.cost)}
                      </Button>
                      {pricing === row.key && (
                        <ModelPricePopover
                          model={row}
                          onRefresh={onRefreshPrice}
                          onSaveLocal={onSaveLocalPrice}
                          onClearLocal={onClearLocalPrice}
                          onClose={closePricing}
                        />
                      )}
                    </>
                  ) : (
                    money(row.cost)
                  )}
                </span>
              </div>
            ))}
          </div>
        ) : view.total === 0 ? (
          <div className="plan-empty">
            {usage?.missingSource ? `没有找到 ${name} 的本地记录` : '本周期还没有用量'}
            {catalogPlan && !catalogPlan.routes.length ? ' · 还没设渠道' : ''}
          </div>
        ) : null)}
    </section>
  )
}
