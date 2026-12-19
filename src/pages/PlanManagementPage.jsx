/**
 * 订阅管理页：每个套餐一张卡（3.0.0 起套餐可以自己加），底下一张「未归套餐」卡。
 * - 套餐清单从主进程读；清单变了（加、移走、改渠道）整组卡重挂，数据钩子照新清单读。
 * - 读不到清单（旧主进程或出错）时照升级前的两张卡显示。
 * @module pages/PlanManagementPage
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import PageShell from '../components/PageShell'
import Button from '../components/Button/Button'
import { notifyToast } from '../components/Toast'
import { confirmDialog } from '../components/Modal/confirmDialog'
import PlanCard from './plan/components/PlanCard'
import AddPlanMenu from './plan/components/AddPlanMenu'
import UnassignedCard from './plan/components/UnassignedCard'
import usePlanData from './plan/usePlanData'
import './plan/plan.css'

const FALLBACK = { plans: [{ id: 'claude', templateId: 'claude', name: 'Claude Code', currency: 'USD', routes: [] }, { id: 'codex', templateId: 'codex', name: 'Codex', currency: 'USD', routes: [] }], templates: [] }

/** @param {{catalog: object, keyHints: Array<object>, onChanged: Function}} props @returns {JSX.Element} */
function PlanCards({ catalog, keyHints, onChanged }) {
  const { cards } = usePlanData(notifyToast, catalog.plans)
  const byId = Object.fromEntries(catalog.plans.map((p) => [p.id, p]))
  const savePlan = useCallback(async (planId, patch) => {
    let result = null
    try {
      result = await window.electronAPI.updatePlan({ planId, ...patch })
    } catch {}
    if (!result?.success) {
      notifyToast({ message: result?.error === 'CURRENCY_LOCKED' ? '已经填过订阅费，币种不能改；要换币种请新加一张卡' : '套餐设置没保存上', type: 'error' })
      return { success: false }
    }
    notifyToast({ message: '套餐设置已保存', type: 'success' })
    onChanged(result.data)
    return { success: true }
  }, [onChanged])
  const removePlan = useCallback((plan) => {
    confirmDialog({
      title: `从列表移走「${plan.name}」？`,
      description: '只是不再显示这张卡，已经填的订阅费、周期和渠道都留着；以后从同一个模板加回来会接上最近移走的那张。',
      confirmText: '移走',
      danger: true,
      onConfirm: async () => {
        let result = null
        try {
          result = await window.electronAPI.removePlan({ planId: plan.id })
        } catch {}
        if (!result?.success) {
          notifyToast({ message: '没移走，再试一次', type: 'error' })
          return false
        }
        onChanged(result.data)
        // confirmDialog 要 onConfirm 返回 true 才关
        return true
      },
    })
  }, [onChanged])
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
            currencyLocked={Boolean(card.plan?.cycles?.length)}
            keyHints={keyHints}
            onSavePlan={(patch) => savePlan(card.planId, patch)}
            onRemovePlan={() => plan && removePlan(plan)}
          />
        )
      })}
    </div>
  )
}

/** @returns {JSX.Element} 订阅管理页 */
export default function PlanManagementPage() {
  // 主进程没有清单接口（旧版本或测试替身）时直接按升级前的两张卡显示，不等异步
  const [catalog, setCatalog] = useState(() => (window.electronAPI?.listPlanCatalog ? null : FALLBACK))
  const [keyHints, setKeyHints] = useState([])
  const [menu, setMenu] = useState(false)
  const [revision, setRevision] = useState(0)
  const load = useCallback(async () => {
    if (!window.electronAPI?.listPlanCatalog) return
    let result = null
    try {
      result = await window.electronAPI?.listPlanCatalog?.()
    } catch {}
    setCatalog(result?.success ? result.data : FALLBACK)
  }, [])
  useEffect(() => {
    void load()
    window.electronAPI?.getPlanKeyHints?.().then((r) => r?.success && setKeyHints(r.data)).catch(() => {})
  }, [load])
  const changed = useCallback((next) => {
    setCatalog((old) => ({ ...next, templates: old?.templates || [] }))
    setRevision((n) => n + 1)
  }, [])
  const addPlan = useCallback(async (templateId) => {
    setMenu(false)
    let result = null
    try {
      result = await window.electronAPI.addPlan({ templateId })
    } catch {}
    if (!result?.success) {
      notifyToast({ message: '没加上，再试一次', type: 'error' })
      return
    }
    changed(result.data)
    notifyToast({ message: '已加上，点卡片里的「设置」填订阅费', type: 'success' })
  }, [changed])
  // 「归到」排队一个个来，每次按上一次存完的最新清单追加，连点两条不会互相覆盖
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  const assignQueue = useRef(Promise.resolve())
  const assign = useCallback((planId, route) => {
    const run = async () => {
      const plan = catalogRef.current?.plans.find((p) => p.id === planId)
      if (!plan) return
      // 主进程原子地把这条渠道「指定」给这张卡，并去掉别的卡上的同一指定，归属唯一
      let result = null
      try {
        result = await window.electronAPI.assignChannel({ planId, source: route.source, ...(route.provider ? { provider: route.provider } : {}) })
      } catch {}
      if (!result?.success) {
        notifyToast({ message: '没归上，再试一次', type: 'error' })
        return
      }
      catalogRef.current = { ...result.data, templates: catalogRef.current?.templates || [] }
      changed(result.data)
      notifyToast({ message: `已归到「${plan.name}」`, type: 'success' })
    }
    assignQueue.current = assignQueue.current.then(run, run)
    return assignQueue.current
  }, [changed])
  const plans = catalog?.plans || []
  const actions = (
    <span className="plan-add-anchor">
      <Button size="sm" onClick={() => setMenu((old) => !old)} disabled={!catalog?.templates?.length}>
        添加套餐
      </Button>
      {menu && <AddPlanMenu templates={catalog.templates} onPick={addPlan} onClose={() => setMenu(false)} />}
    </span>
  )
  return (
    <PageShell title="订阅管理" native className="plan-page" actions={actions}>
      <div className="plan-scroll np-scroll" data-testid="plan-content-scroll-container">
        {catalog && (
          <>
            <PlanCards key={plans.map((p) => `${p.id}:${p.name}:${p.currency}:${JSON.stringify(p.routes)}`).join('|')} catalog={catalog} keyHints={keyHints} onChanged={changed} />
            {window.electronAPI?.queryUnassignedUsage && <UnassignedCard plans={plans} revision={revision} onAssign={assign} />}
          </>
        )}
      </div>
    </PageShell>
  )
}
