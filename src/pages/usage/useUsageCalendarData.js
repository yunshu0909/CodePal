/** Cached month projections, neighbor-month context for month starts and shared-batch daily progress for the keep-alive page. @module pages/usage/useUsageCalendarData */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getBeijingDayKey, shiftMonth } from './calendarUtils'

/** 今天和前几天里有没有用量；一条都没有时先不显示 0（可能是刚装上），等最终结果 */
const hasUsage = (days) => Object.values(days || {}).some((day) => day?.status === 'failed' || day?.total > 0)

/** @param {boolean} isActive @returns {object} */
export default function useUsageCalendarData(isActive = true) {
  const [today, setToday] = useState(() => getBeijingDayKey())
  const [month, setMonth] = useState(() => getBeijingDayKey().slice(0, 7))
  const [selected, setSelected] = useState(() => getBeijingDayKey())
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState({ processedDays: 0, totalDays: 0 })
  // 第一次算这个月时，跟着进度先到的今天和前 7 天
  const [recentDays, setRecentDays] = useState({})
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
      setRecentDays({})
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
      // 整月由请求返回的最终快照统一给出，不能把进行中的半成品当完整结果显示；
      // 进度里只有今天和前 7 天是逐天算准的，可以先显示
      setProgress({ processedDays: event.processedDays, totalDays: event.totalDays })
      setRecentDays(hasUsage(event.recent?.days) ? event.recent.days : {})
    })
    const remove = window.electronAPI.onUsageStatisticsChanged?.((event) => {
      // 后台又补好一段往期：这个月没变
      if (event?.kind === 'history') return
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
  const days = { ...previousDays, ...(loading ? recentDays : {}), ...(currentData?.days || {}) }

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