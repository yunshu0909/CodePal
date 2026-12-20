/** Cached month projections, neighbor-month context for month starts and shared-batch daily progress for the keep-alive page. @module pages/usage/useUsageCalendarData */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getBeijingDayKey, shiftMonth } from './calendarUtils'

/** @param {boolean} isActive @returns {object} */
export default function useUsageCalendarData(isActive = true) {
  const [today, setToday] = useState(() => getBeijingDayKey())
  const [month, setMonth] = useState(() => getBeijingDayKey().slice(0, 7))
  const [selected, setSelected] = useState(() => getBeijingDayKey())
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState({ processedDays: 0, totalDays: 0 })
  const [, setNeighborVersion] = useState(0)
  const requestId = useRef(null)
  const neighborRequests = useRef({})
  const cache = useRef({})
  const mounted = useRef(true)
  const active = useRef(isActive)
  const dirty = useRef(false)
  const selectedRef = useRef(selected)
  active.current = isActive
  selectedRef.current = selected

  const selectDefault = useCallback((result) => {
    setSelected((prev) => {
      if (prev?.slice(0, 7) === result.month && result.days[prev]?.status === 'ready') return prev
      if (result.month === result.today.slice(0, 7)) return result.today
      return (
        Object.keys(result.days)
          .filter((key) => result.days[key].status === 'ready' && result.days[key].total > 0)
          .sort()
          .at(-1) || null
      )
    })
  }, [])

  const load = useCallback(
    async (requestMonth, options = {}) => {
      const taskId = crypto.randomUUID()
      const retryDate = options.retryDate
      requestId.current = taskId
      if (!cache.current[requestMonth]) setLoading(true)
      setError('')
      setProgress({ processedDays: 0, totalDays: 0 })
      const apply = (result) => {
        if (!mounted.current || requestId.current !== taskId) return
        const merged = retryDate
          ? { ...cache.current[requestMonth], ...result, days: { ...cache.current[requestMonth]?.days, ...result.days } }
          : result
        merged.total = Object.values(merged.days || {}).reduce((sum, day) => sum + (day.status === 'ready' ? day.total : 0), 0)
        merged.failedDays = Object.values(merged.days || {}).filter((day) => day.status === 'failed').length
        merged.complete = merged.failedDays === 0
        cache.current[requestMonth] = merged
        setData(merged)
        setToday(merged.today)
        selectDefault(merged)
      }
      try {
        const response = await window.electronAPI.aggregateUsageCalendar({
          month: requestMonth,
          taskId,
          ...(retryDate ? { retryDate } : {}),
        })
        if (requestId.current !== taskId || !mounted.current) return
        if (!response.success) throw Error(response.error || '统计失败，请重试')
        apply(response.data)
        dirty.current = false
      } catch (e) {
        if (mounted.current && requestId.current === taskId) setError(e.message || '统计失败，请重试')
      } finally {
        if (mounted.current && requestId.current === taskId) {
          setLoading(Boolean(cache.current[requestMonth]?.loading))
        }
      }
    },
    [selectDefault]
  )

  const loadNeighbor = useCallback(async (requestMonth) => {
    if (!requestMonth || cache.current[requestMonth] || neighborRequests.current[requestMonth]) return
    const taskId = crypto.randomUUID()
    neighborRequests.current[requestMonth] = taskId
    try {
      const response = await window.electronAPI.aggregateUsageCalendar({ month: requestMonth, taskId })
      if (!mounted.current || neighborRequests.current[requestMonth] !== taskId) return
      if (response?.success && response.data) {
        const result = response.data
        result.total = Object.values(result.days || {}).reduce(
          (sum, day) => sum + (day.status === 'ready' ? day.total : 0),
          0
        )
        cache.current[requestMonth] = result
        setNeighborVersion((value) => value + 1)
      }
    } catch {
      // 邻月只用于月初参考，读失败不影响当月页面
    } finally {
      if (neighborRequests.current[requestMonth] === taskId) delete neighborRequests.current[requestMonth]
    }
  }, [])

  const monthRef = useRef(month)
  monthRef.current = month
  useEffect(() => {
    mounted.current = true
    const unsubscribe = window.electronAPI.onUsageCalendarProgress?.((event) => {
      if (!mounted.current || event.taskId !== requestId.current) return
      setProgress({ processedDays: event.processedDays, totalDays: event.totalDays })
      if (event.data) {
        const merged = { ...event.data, days: { ...cache.current[event.data.month]?.days, ...event.data.days } }
        setData(merged)
        setToday(merged.today)
      }
    })
    const remove = window.electronAPI.onUsageStatisticsChanged?.(() => {
      dirty.current = true
      setToday(getBeijingDayKey())
      const selectedMonth = selectedRef.current?.slice(0, 7)
      if (selectedMonth) {
        const previousMonth = shiftMonth(selectedMonth, -1)
        delete cache.current[previousMonth]
        delete neighborRequests.current[previousMonth]
      }
      if (active.current) void load(monthRef.current)
    })
    return () => {
      mounted.current = false
      requestId.current = null
      unsubscribe?.()
      remove?.()
    }
  }, [])

  useEffect(() => {
    if (!isActive) return
    const cached = cache.current[month]
    if (cached && !dirty.current) {
      setData(cached)
      setLoading(Boolean(cached.loading))
      selectDefault(cached)
    } else {
      setData(cache.current[month] || null)
      load(month)
    }
    return () => {
      requestId.current = null
    }
  }, [isActive, month, load, selectDefault])

  useEffect(() => {
    if (!isActive) return
    const activeData = data?.month === month ? data : null
    if (!activeData?.earliestDate) return
    if (!selected || selected.slice(0, 7) !== month) return
    const dayOfMonth = Number(selected.slice(8))
    if (!(dayOfMonth >= 1 && dayOfMonth <= 7)) return
    const previousMonth = shiftMonth(month, -1)
    if (previousMonth < activeData.earliestDate.slice(0, 7)) return
    if (!cache.current[previousMonth] && !neighborRequests.current[previousMonth]) {
      void loadNeighbor(previousMonth)
    }
  }, [isActive, month, selected, data, loadNeighbor])

  const currentData = data?.month === month ? data : null
  const previousMonth = shiftMonth(month, -1)
  const previousDays = cache.current[previousMonth]?.days || {}
  const days = { ...previousDays, ...(currentData?.days || {}) }

  return {
    today,
    month,
    setMonth,
    selected,
    setSelected,
    data: currentData,
    days,
    loading,
    error,
    progress,
    retry: (date) => {
      if (date) setSelected(date)
      return load(month, { retryDate: date })
    },
    refresh: () => load(month),
  }
}