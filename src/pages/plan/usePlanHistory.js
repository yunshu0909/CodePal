/**
 * 按卡取订阅往期（接口 C `window.electronAPI.planHistory({ planId })`）。
 * - 统计变化时由页面传进来的 statsRevision 触发重取。
 * - 旧主进程没有 planHistory 时返回 supported=false，卡片用账本 + queryPlan 的兜底显示。
 * @module pages/plan/usePlanHistory
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { pageMemory, useRemember } from '../../store/pageMemory'

/** @param {string} planId @param {{version?: number, revision?: number, statsRevision?: number, priceRevision?: number}} [deps] @returns {object} */
export default function usePlanHistory(planId, { version, revision, statsRevision, priceRevision } = {}) {
  const supported = typeof window !== 'undefined' && typeof window.electronAPI?.planHistory === 'function'
  const memory = pageMemory('plan-history:' + planId)
  const [state, setState] = useState(() => {
    const recalled = supported && Array.isArray(memory.value) ? memory.value : null
    return { cycles: recalled, loading: supported && recalled == null, error: null, loaded: recalled != null }
  })
  useRemember(memory, supported ? state.cycles : null)
  const alive = useRef(true)
  const ticket = useRef(0)
  const read = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.planHistory !== 'function') {
      setState({ cycles: null, loading: false, error: null, loaded: false })
      return null
    }
    const my = ++ticket.current
    setState((old) => ({ ...old, loading: old.cycles == null, error: null }))
    try {
      const result = await api.planHistory({ planId })
      if (!alive.current || my !== ticket.current) return null
      if (!result?.success) throw new Error(result?.error || 'PLAN_HISTORY_FAILED')
      const cycles = Array.isArray(result.data?.cycles) ? result.data.cycles : []
      setState({ cycles, loading: false, error: null, loaded: true })
      return cycles
    } catch {
      if (!alive.current || my !== ticket.current) return null
      setState((old) => ({ ...old, loading: false, error: 'PLAN_HISTORY_FAILED' }))
      return null
    }
  }, [planId])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      ticket.current += 1
    }
  }, [])
  useEffect(() => {
    void read()
  }, [read, version, revision, statsRevision, priceRevision])
  return { ...state, supported, refetch: read }
}