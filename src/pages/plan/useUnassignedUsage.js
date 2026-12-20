/**
 * 本月「没算进订阅的用量」（接口 D `queryUnassignedUsage`）。
 * 变更清单 / 统计变化后由 revision / statsRevision 触发重取。
 * @module pages/plan/useUnassignedUsage
 */
import { useEffect, useRef, useState } from 'react'
import { pageMemory, useRemember } from '../../store/pageMemory'

/** @returns {{start: string, end: string}} 本月（北京时间）起止，end 不含 */
export function thisMonthRange() {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const [y, m] = today.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return { start: `${y}-${String(m).padStart(2, '0')}-01`, end: next }
}

/** @param {number} revision @param {number} statsRevision @param {number} priceRevision @returns {{data: object|null, error: boolean, loading: boolean}} */
export default function useUnassignedUsage(revision, statsRevision, priceRevision = 0) {
  const hasApi = typeof window !== 'undefined' && typeof window.electronAPI?.queryUnassignedUsage === 'function'
  const memory = pageMemory('plan-unassigned-usage')
  const [state, setState] = useState(() => {
    const recalled = memory.value && typeof memory.value === 'object' ? memory.value : null
    return { data: recalled, error: false, loading: hasApi && recalled == null }
  })
  useRemember(memory, state.data)
  const alive = useRef(true)
  const ticket = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      ticket.current += 1
    }
  }, [])
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    if (typeof api?.queryUnassignedUsage !== 'function') {
      setState({ data: null, error: false, loading: false })
      return
    }
    const my = ++ticket.current
    const range = thisMonthRange()
    setState((old) => ({ ...old, loading: old.data == null }))
    Promise.resolve(api.queryUnassignedUsage(range))
      .then((result) => {
        if (!alive.current || my !== ticket.current) return
        if (result?.success) setState({ data: result.data, error: false, loading: false })
        else setState((old) => ({ ...old, error: true, loading: false }))
      })
      .catch(() => {
        if (!alive.current || my !== ticket.current) return
        setState((old) => ({ ...old, error: true, loading: false }))
      })
  }, [revision, statsRevision, priceRevision])
  return state
}