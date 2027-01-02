/**
 * 订阅管理页（3.0.1 D4，P-01～P-10）。
 * - 我的订阅：每张卡由 usePlanData 读账本 / 存设置，往期由 planHistory 取。
 * - 添加订阅：哪家 + 每月 + 扣费日，添加后对新卡保存价格和扣费日。
 * - 没算进订阅的用量：逐行写原因，可归到订阅 / 按量付费 / 添加订阅。
 * @module pages/PlanManagementPage
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PageShell from '../components/PageShell'
import Button from '../components/Button/Button'
import { notifyToast } from '../components/Toast'
import PlanCard from './plan/components/PlanCard'
import UnassignedList from './plan/components/UnassignedList'
import AddSubscriptionPopover, { matchTemplateForRow, useAddSubscriptionForm } from './plan/components/AddSubscriptionPopover'
import usePlanData from './plan/usePlanData'
import useUnassignedUsage from './plan/useUnassignedUsage'
import usePlanMonthUsage from './plan/usePlanMonthUsage'
import { hasFeePlan, noFeePeriod } from './plan/planPresentation'
import './plan/plan.css'

const FALLBACK = {
  plans: [
    { id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [] },
    { id: 'codex', templateId: 'codex', name: 'Codex', currency: 'USD', routes: [] },
  ],
  templates: [],
}
const SAVE_FAIL_TEXT = '没存上：写不进 CodePal 设置文件，填的数还在，可以再点一次'
const makeOperationId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`

/** @param {object} data 主进程返回的清单 @param {object|null} old 当前清单 @returns {object} */
function normalizeCatalog(data, old) {
  const source = Array.isArray(data) ? { plans: data } : data && typeof data === 'object' ? data : {}
  const plans = Array.isArray(source.plans) ? source.plans : Array.isArray(old?.plans) ? old.plans : []
  const templates = Array.isArray(source.templates) && source.templates.length
    ? source.templates
    : Array.isArray(old?.templates) ? old.templates : []
  return { ...old, ...source, plans, templates }
}

/** @param {{catalog: object, revision: number, statsRevision: number, historyRevision: number, priceRevision: number, onChanged: Function, onPriceSaved: Function}} props @returns {JSX.Element} */
function PlanCards({ catalog, revision, statsRevision, historyRevision, priceRevision, onChanged, onPriceSaved }) {
  const { cards } = usePlanData(notifyToast, catalog.plans)
  const monthStart = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7) + '-01'
  // 只看没填订阅费的卡自己的账本 / 预填扣费日；本期起点早于本月 1 号时才需要上月明细
  const needsPreviousMonth = cards.some((card) => {
    if (hasFeePlan(card.plan)) return false
    const today = card.today || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
    return noFeePeriod(card.plan, card.metadata, today).start < monthStart
  })
  const monthUsage = usePlanMonthUsage(statsRevision, priceRevision, { needsPreviousMonth })
  const byId = useMemo(() => Object.fromEntries(catalog.plans.map((plan) => [plan.id, plan])), [catalog.plans])
  return (
    <div className="plan-cards" data-testid="plan-page-content">
      {cards.map((card) => {
        const plan = byId[card.planId]
        return (
          <PlanCard
            key={card.planId}
            {...card}
            name={plan?.name || card.name}
            currency={plan?.currency || 'USD'}
            templateId={plan?.templateId || card.planId}
            catalogPlan={plan?.routes ? plan : null}
            revision={revision}
            statsRevision={historyRevision}
            priceRevision={priceRevision}
            monthUsage={monthUsage}
            onPriceSaved={onPriceSaved}
            onSave={(settings, id) => card.onSave(settings, id)}
          />
        )
      })}
    </div>
  )
}

/** @returns {JSX.Element} 订阅管理页 */
export default function PlanManagementPage() {
  // 主进程没有清单接口（旧版本或测试替身）时按升级前的两张卡显示，不等异步
  const [catalog, setCatalog] = useState(() => (window.electronAPI?.listPlanCatalog ? null : FALLBACK))
  const [revision, setRevision] = useState(0)
  const [statsRevision, setStatsRevision] = useState(0)
  // 往期那排：统计变化要重取，后台每补好一段也要
  const [historyRevision, setHistoryRevision] = useState(0)
  const [priceRevision, setPriceRevision] = useState(0)
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog

  const loadCatalog = useCallback(async () => {
    if (typeof window.electronAPI?.listPlanCatalog !== 'function') return
    let result = null
    try {
      result = await window.electronAPI.listPlanCatalog()
    } catch {}
    setCatalog((old) => (result?.success ? normalizeCatalog(result.data, old || FALLBACK) : old || FALLBACK))
  }, [])

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  // 统计变化由页面自己订阅：P-07 没有订阅卡时，下面的列表和本月用量也要跟着刷新。
  // 清单变化后重新订阅，保证卡片重挂后页面这份监听仍然在（真实 preload 会同时通知所有监听）。
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.onUsageStatisticsChanged !== 'function') return undefined
    const remove = api.onUsageStatisticsChanged((event) => {
      setHistoryRevision((v) => v + 1)
      if (event?.kind !== 'history') setStatsRevision((v) => v + 1)
    })
    return () => {
      if (typeof remove === 'function') remove()
    }
  }, [catalog])

  const unassigned = useUnassignedUsage(revision, statsRevision, priceRevision)
  const handlePriceSaved = useCallback(() => setPriceRevision((v) => v + 1), [])
  const looseRows = useMemo(
    () => [...(unassigned.data?.unassigned || []), ...(unassigned.data?.ambiguous || [])],
    [unassigned.data],
  )

  const changed = useCallback((next) => {
    const normalized = normalizeCatalog(next, catalogRef.current)
    catalogRef.current = normalized
    setCatalog(normalized)
    setRevision((n) => n + 1)
  }, [])

  const applyCatalogResult = useCallback(async (data) => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    const old = catalogRef.current
    const fromResult = normalizeCatalog(data, old)
    let next = fromResult
    if (typeof api?.listPlanCatalog === 'function') {
      try {
        const listed = await api.listPlanCatalog()
        if (listed?.success) {
          const fromList = normalizeCatalog(listed.data, old || fromResult)
          // 测试 / 旧主进程可能给固定的旧清单：结果已经变了而重取还是旧的，优先用操作返回的清单
          const listedSameAsOld = JSON.stringify(fromList.plans) === JSON.stringify(old?.plans)
          const resultChanged = JSON.stringify(fromResult.plans) !== JSON.stringify(old?.plans)
          next = listedSameAsOld && resultChanged && (data?.plans || Array.isArray(data)) ? fromResult : fromList
        }
      } catch {}
    }
    catalogRef.current = next
    setCatalog(next)
    setRevision((n) => n + 1)
  }, [])

  const handleAssign = useCallback(async (plan, row) => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    const payload = { planId: plan.id, source: row.source, ...(row.provider && row.provider !== 'unknown' ? { provider: row.provider } : {}) }
    let result = null
    try {
      result = await api.assignChannel(payload)
    } catch {}
    if (!result?.success) {
      notifyToast({ message: '没归上，再试一次', type: 'error' })
      return
    }
    await applyCatalogResult(result.data)
    notifyToast({ message: `已归到「${plan.name}」`, type: 'success' })
  }, [applyCatalogResult])

  const handlePayg = useCallback(async (row, payg) => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.setChannelPayg !== 'function') {
      notifyToast({ message: '没存上，再试一次', type: 'error' })
      return
    }
    const payload = { source: row.source, ...(row.provider && row.provider !== 'unknown' ? { provider: row.provider } : {}), payg }
    let result = null
    try {
      result = await api.setChannelPayg(payload)
    } catch {}
    if (!result?.success) {
      notifyToast({ message: '没存上，再试一次', type: 'error' })
      return
    }
    await applyCatalogResult(result.data)
    notifyToast({ message: payg ? '已标成按量付费' : '已改回没归属', type: 'success' })
  }, [applyCatalogResult])

  const handleAdd = useCallback(async ({ templateId, currency, currencyChanged, price, billingDay, createdPlanId }) => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    let added = null
    let nextCatalog = null
    if (createdPlanId) {
      // 上一次 addPlan 已经建好卡、只是 savePlan 失败：这次只对这张卡重试保存，不再建新卡
      added = (catalogRef.current?.plans || []).find((plan) => plan.id === createdPlanId) || null
      if (!added) {
        const template = (catalogRef.current?.templates || []).find((item) => item.id === templateId)
        added = { id: createdPlanId, name: template?.name || templateId }
      }
    } else {
      if (typeof api?.addPlan !== 'function') {
        notifyToast({ message: '保存失败', type: 'error' })
        return { success: false, message: SAVE_FAIL_TEXT }
      }
      let result = null
      try {
        result = await api.addPlan({ templateId, ...(currencyChanged ? { currency } : {}) })
      } catch {}
      if (!result?.success) {
        notifyToast({ message: '保存失败', type: 'error' })
        return { success: false, message: SAVE_FAIL_TEXT }
      }
      const previousIds = new Set((catalogRef.current?.plans || []).map((plan) => plan.id))
      nextCatalog = normalizeCatalog(result.data, catalogRef.current)
      added = nextCatalog.plans.find((plan) => !previousIds.has(plan.id)) || nextCatalog.plans.at(-1) || null
    }
    // 先把新卡（或归档加回来的卡）的价格和扣费日存进账本，再让新卡挂上来读；
    // 先 readPlan 拿真实 version（归档的卡账本 version 可能 > 0）
    if (added && typeof api?.savePlan === 'function') {
      let read = null
      try {
        read = await api.readPlan({ planId: added.id })
      } catch {}
      if (!read?.success) {
        if (nextCatalog) changed(nextCatalog)
        notifyToast({ message: '保存失败', type: 'error' })
        return { success: false, message: SAVE_FAIL_TEXT, createdPlanId: added.id }
      }
      const expectedVersion = Number.isInteger(read.data?.plan?.version) ? read.data.plan.version : 0
      const autoRenew = read.data?.plan?.autoRenew === true
      let saved = null
      try {
        saved = await api.savePlan({
          planId: added.id,
          price,
          billingDay,
          autoRenew,
          operationId: makeOperationId(),
          expectedVersion,
        })
      } catch {}
      if (!saved?.success) {
        if (nextCatalog) changed(nextCatalog)
        notifyToast({ message: '保存失败', type: 'error' })
        return { success: false, message: SAVE_FAIL_TEXT, createdPlanId: added.id }
      }
    } else if (nextCatalog) {
      changed(nextCatalog)
    }
    let finalCatalog = nextCatalog || catalogRef.current
    if (typeof api?.listPlanCatalog === 'function') {
      try {
        const listed = await api.listPlanCatalog()
        if (listed?.success) {
          const fromList = normalizeCatalog(listed.data, catalogRef.current || finalCatalog)
          const hasAdded = !added || fromList.plans.some((plan) => plan.id === added.id)
          if (hasAdded) finalCatalog = fromList
        }
      } catch {}
    }
    changed(finalCatalog)
    const template = (catalogRef.current?.templates || []).find((item) => item.id === templateId)
    notifyToast({ message: `已添加 ${added?.name || template?.name || templateId}`, type: 'success' })
    return { success: true }
  }, [changed])

  const plans = catalog?.plans || []
  const templates = catalog?.templates || []
  // 弹层状态放在页面层：空态 ↔ 有卡切换时按钮里的弹层会重挂，选中/输入/错误/已建卡 id 都不丢
  const addForm = useAddSubscriptionForm({ templates, plans, rows: looseRows, onAdd: handleAdd })
  const openAddForRow = useCallback((row) => {
    const templateList = catalogRef.current?.templates || []
    const matched = matchTemplateForRow(templateList, row)
    addForm.openAdd(matched?.id || null)
  }, [addForm])

  const addPopover = addForm.open && (
    <span className="plan-add-anchor">
      <AddSubscriptionPopover
        form={addForm}
        templates={templates}
        rows={looseRows}
      />
    </span>
  )

  const addButton = (
    <span className="plan-add-anchor">
      <Button
        size="sm"
        disabled={!templates.length}
        onClick={() => {
          if (addForm.open) addForm.close()
          else addForm.openAdd()
        }}
      >
        添加订阅
      </Button>
      {addPopover}
    </span>
  )

  const empty = catalog && plans.length === 0
  return (
    <PageShell title="订阅管理" native className="plan-page">
      <div className="plan-scroll np-scroll" data-testid="plan-content-scroll-container">
        {!catalog ? (
          <>
            <div className="plan-head">
              <div className="np-glabel plan-glabel"><span>我的订阅</span></div>
            </div>
            <div className="plan-cards">
              {[0, 1].map((index) => (
                <div className="np-card plan-card plan-sk" key={index}>
                  <div className="np-card-hd plan-card-hd">
                    <b className="np-card-title"><span className="np-sk np-sk--pulse" style={{ width: 110, height: 16 }} /></b>
                  </div>
                  <div className="plan-hero-row">
                    <span className="np-sk np-sk--pulse" style={{ width: 90, height: 40 }} />
                  </div>
                  <div className="np-sub plan-sub"><span className="np-sk np-sk--pulse" style={{ width: 240 }} /></div>
                </div>
              ))}
            </div>
          </>
        ) : empty ? (
          <section className="np-card plan-empty-card" data-testid="plan-empty-state">
            <span className="plan-app plan-empty-icon">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect x="2.5" y="4" width="11" height="8" rx="1.5" />
                <path d="M2.5 7h11" />
              </svg>
            </span>
            <b>还没有订阅</b>
            <p>本机没认出订阅，也还没有用量记录</p>
            {addButton}
          </section>
        ) : (
          <>
            <div className="plan-head">
              <div className="np-glabel plan-glabel">
                <span>我的订阅</span>
                <span className="cnt">{plans.length} 个</span>
              </div>
              {addButton}
            </div>
            <PlanCards
              key={`${plans.map((plan) => `${plan.id}:${plan.name}:${plan.currency}:${JSON.stringify(plan.routes)}`).join('|')}|${revision}`}
              catalog={catalog}
              revision={revision}
              statsRevision={statsRevision}
              historyRevision={historyRevision}
              priceRevision={priceRevision}
              onChanged={changed}
              onPriceSaved={handlePriceSaved}
            />
            <UnassignedList
              data={unassigned.data}
              error={unassigned.error}
              plans={plans}
              onAssign={handleAssign}
              onPayg={handlePayg}
              onOpenAdd={openAddForRow}
            />
          </>
        )}
      </div>
    </PageShell>
  )
}