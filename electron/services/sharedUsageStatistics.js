/**
 * Shared source/day Token statistics for calendars, ranges and subscription costs.
 * - One queue, atomic source-aware snapshots and one published sampling clock.
 * - Reuse the existing scanners and aggregators; queries never refresh cached days.
 * - 第一次打开：今天先算、先给看，最近几天和每张卡这一期接着算，更早的在后台一小段一小段补（usageHistoryFill）。
 * @module services/sharedUsageStatistics
 */
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const {
  aggregateByModel,
  aggregateByProject,
  releaseDshWindow,
} = require('./usageLogScanService')
const {
  DAILY_SUMMARY_SCHEMA_VERSION,
  buildDailySummary,
  normalizeDailySummary,
  mergeDailySummaries,
} = require('./dailySummaryService')
const { createBackgroundUsageService } = require('./backgroundUsageService')
const { createLogScanWindowContext } = require('../logScanner')
const { createExtraSourceAdapters } = require('./usageSources')
const { createUsageSourceScanner } = require('./usageSourceScan')
const { DAY, dayKey, midnight, validDay, nextDay, previousDay, shiftMonth, monthEnd } = require('./usageDates')
const { sourcePath, sourceRootPath, tildePath } = require('./usageSourceRoots')
const { createStatisticsStorage } = require('./usageStatisticsStorage')
const { createDayRows } = require('./usageDayRows')
const { createDayScan, failureReason, stableCode } = require('./usageDayScan')
const { createHistoryFill } = require('./usageHistoryFill')
// 旧账（只有总数的旧版日缓存）覆盖的就是这三家；重建判断只比较它们（3.0.0 计划第 10 节第 3 条）
const SOURCES = ['claude', 'codex', 'dsh'],
  FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']
const SCHEMA = 1,
  SEMANTICS = `source-day-v1:daily-${DAILY_SUMMARY_SCHEMA_VERSION}`,
  EARLIEST_TTL = 3600000,
  // 今天加前 7 天：用量页最上面那几个数要用的就是这几天，第一次打开先算它们
  RECENT_DAYS = 8,
  // 3.0.0 加了 agy / ZCode / Kimi Code / MiniMax Code；3.0.2 加了 Crewdeck 的
  // crewdeck-dsh / crewdeck-claude 两个补充来源：升级后要重新探测一次最早日
  SOURCES_VERSION = 3
// 补充来源对外仍只显示主来源名：Crewdeck 的 dsh 并进 DeepSeek Harness，claude 并进 Claude Code
const SOURCE_ALIASES = { 'crewdeck-dsh': 'dsh', 'crewdeck-claude': 'claude' }
const displaySourceId = (id) => SOURCE_ALIASES[id] || id

/** 子进程扫描执行器；由 Electron 主进程启动时注入（单测/Node 默认不注入，走同进程扫描） */
let usageScanIsolatedRunner = null

/**
 * 注入子进程扫描执行器（主进程启动时调用一次；传 null 撤销注入）
 * @param {((request: object) => Promise<Array<object>>)|null} runner - 执行器
 */
function setUsageScanIsolatedRunner(runner) {
  usageScanIsolatedRunner = typeof runner === 'function' ? runner : null
}

/** @param {object} options Optional isolated storage/scanners/clock. @returns {object} Shared statistics authority. */
function createSharedUsageStatistics(options = {}) {
  const {
    homeDir = os.homedir(),
    storage = createStatisticsStorage(homeDir),
    scanFn,
    sourceStatusFn,
    earliestFn,
    sourceEarliestFn,
    legacyReadFn,
    nowFn = () => new Date(),
    env,
    platform,
  } = options
  const injectedScan = Boolean(scanFn || sourceStatusFn)
  const background =
    options.background !== undefined
      ? options.background
      : injectedScan
        ? null
        : createBackgroundUsageService({ homeDir, env })
  // 新来源（agy / ZCode / Kimi Code / MiniMax Code + Crewdeck 两个补充来源）；注入了主扫描器的测试默认不带，要测就显式传
  const extraSources =
    options.extraSources !== undefined
      ? options.extraSources
      : injectedScan
        ? {}
        : createExtraSourceAdapters({ homeDir, env, platform })
  const backgroundDefault = options.background === undefined && !injectedScan
  const extraSourcesDefault = options.extraSources === undefined && !injectedScan
  const hasOwnScanExecutor = Object.prototype.hasOwnProperty.call(options, 'scanExecutor')
  const resolveScanExecutor = () => {
    if (hasOwnScanExecutor) return typeof options.scanExecutor === 'function' ? options.scanExecutor : null
    return typeof usageScanIsolatedRunner === 'function' ? usageScanIsolatedRunner : null
  }
  const defaultScanner = createUsageSourceScanner({ homeDir, env, platform, background, extraSources })
  const rootOptions = { homeDir, env: defaultScanner.toolEnv, platform }
  const toolEnv = defaultScanner.toolEnv
  // Injected primary scanners stay isolated unless their test explicitly supplies a background adapter.
  const extraIds = Object.keys(extraSources || {})
  const sourceIds = [...SOURCES, ...(background ? ['codepal'] : []), ...extraIds]
  // 补充来源：旧版缓存里可能没有它们；缺了只补扫它们，不重扫上面三家
  const supplementary = new Set([...(background ? ['codepal'] : []), ...extraIds])
  const days = new Map(),
    listeners = new Set(),
    progressListeners = new Set()
  // openDays：整天都要重算的。waitingDays：过完了、只等某一家把记录写完的；分开记，3.0.2 见到 openDays 会整天重扫，清掉别家封好的
  const openDays = new Set(),
    waitingDays = new Set(),
    demand = new Map()
  let tail = Promise.resolve(),
    initialized = null,
    initializedReady = false,
    discoveryPromise = null,
    discovered = false,
    // 这次打开已经找过一遍最早日（可能没找成）
    searched = false,
    earliestDate = null,
    // 三家主来源和存盘里最早的一天找过没有。没找过时 earliestDate 只是「已经算过的里面最早的」
    earliestProbed = false,
    dataCutoff = null,
    revision = 0,
    ticking = null,
    // 启动时「今天、最近几天、每张卡这一期」算完；整月和不急的查询排在它们后面，不插队
    opening = Promise.resolve(),
    lastRunAt = null,
    scans = 0,
    // 扫描子进程反复没了、只好先放下的次数：再往下算也一样，先停下等下次
    interruptions = 0,
    // 对外只读的已发布快照：只在队列任务结束时整体替换，队列外不读盘不写 days
    published = { days: new Map(), cutoff: null, revision: 0 }
  // 只有 Electron 主进程注入了执行器才走子进程；测试/Node 默认走同进程扫描
  const runWithIsolatedScan = (id, start, end, scanOptions, inProcess) => {
    // DSH 已有独立的 utilityProcess 隔离（setDshIsolatedRunner），保持原样
    if (id === 'dsh') return inProcess()
    const executor = resolveScanExecutor()
    if (typeof executor !== 'function') return inProcess()
    return executor({
      source: id,
      start: new Date(start),
      end: new Date(end),
      homeDir,
      env: toolEnv,
      ...(platform ? { platform } : {}),
      strictScan: true,
      onUnfinished: scanOptions?.onUnfinished,
      windowKey: scanOptions?.windowKey ?? null,
      windowStart: scanOptions?.windowStart ? new Date(scanOptions.windowStart) : null,
    })
  }
  const primaryScan =
    scanFn ||
    ((id, start, end, scanOptions = {}) =>
      runWithIsolatedScan(id, start, end, scanOptions, () =>
        defaultScanner.scanSource(id, start, end, scanOptions)
      ))
  const primaryStatus =
    sourceStatusFn ||
    (async (id) => {
      if (id === 'claude' && background?.coversPrimary && (await background.coversPrimary())) return 'missing'
      try {
        const s = await fs.stat(sourcePath(homeDir, id, toolEnv))
        if (!s.isDirectory()) throw Error('SOURCE_NOT_DIRECTORY')
        return 'present'
      } catch (e) {
        if (e.code === 'ENOENT') return 'missing'
        throw e
      }
    })
  const scan = (id, start, end, options = {}) => {
    if (id === 'codepal') {
      const run = () => background.scan(start, end, options)
      return backgroundDefault ? runWithIsolatedScan(id, start, end, options, run) : run()
    }
    if (extraSources && extraSources[id]) {
      const run = () => extraSources[id].scan(start, end, options)
      return extraSourcesDefault ? runWithIsolatedScan(id, start, end, options, run) : run()
    }
    return primaryScan(id, start, end, options)
  }
  const status = (id) => id === 'codepal' ? background.status() : extraSources[id] ? extraSources[id].status() : primaryStatus(id)
  const legacyRead =
    legacyReadFn ||
    (async (key) => {
      try {
        return normalizeDailySummary(
          JSON.parse(await fs.readFile(path.join(homeDir, '.ai-workbench', 'daily-stats', key + '.json'), 'utf8')),
          key
        )
      } catch (e) {
        if (e.code === 'ENOENT' || e instanceof SyntaxError) return null
        throw e
      }
    })
  // 找最早日要读几千个文件的开头：有扫描子进程就交给它，不占主进程
  const earliestIn = async (id) => {
    const executor = resolveScanExecutor()
    const isolated = id === 'codepal' ? backgroundDefault : extraIds.includes(id) ? extraSourcesDefault : true
    if (isolated && typeof executor?.earliest === 'function')
      return executor.earliest({ source: id, homeDir, env: toolEnv, ...(platform ? { platform } : {}) })
    return defaultScanner.earliestOf(id)
  }
  /** 找到一半断了：子进程没了、太久没回话、正在退出。和记录读不读得出无关 */
  const isCutShort = (error) => Boolean(error?.interrupted || error?.disposed || error?.code === 'USAGE_SCAN_WORKER_TIMEOUT')
  /**
   * @param {string[]} ids
   * @returns {Promise<{day: string|null, complete: boolean}>} 这几个来源里最早的一天，读不出的当没有；complete:false 是有的找到一半断了，不能当「没有」
   */
  const earliestAmong = async (ids) => {
    const found = await Promise.allSettled(ids.map(earliestIn))
    return {
      day: found.map((item) => item.value).filter(validDay).sort()[0] || null,
      complete: !found.some((item) => isCutShort(item.reason)),
    }
  }
  const logEarliest = async (id) => {
    if (!sourceEarliestFn) return earliestAmong(id === 'claude' && extraIds.includes('crewdeck-claude') ? ['claude', 'crewdeck-claude'] : [id])
    // Unreadable logs only lose the log-side hint.
    const value = await Promise.resolve(id).then(sourceEarliestFn).catch(() => null)
    return { day: validDay(value) ? value : null, complete: true }
  }
  const earliestMemo = new Map()
  // 单来源最早有用量的日期 = min(日志目录最早日, 逐日缓存里该来源最早有 token 的日)；日志被清理后缓存仍能保住历史
  // Claude 的日志探测要逐文件读首行，按小时缓存
  async function getSourceEarliestDate(id) {
    if (!['claude', 'codex'].includes(id)) throw Error('INVALID_PLAN')
    const hit = earliestMemo.get(id)
    if (hit && nowFn().getTime() - hit.at < EARLIEST_TTL) return hit.value
    await initialize()
    const { day: fromLogs, complete } = await logEarliest(id)
    let fromCache = null
    const cacheSourceIds = id === 'claude' ? ['claude', 'crewdeck-claude'] : [id]
    for (const key of (await storage.list()).sort()) {
      // 日志侧已知最早日时，更晚的缓存日不可能让 min(日志, 缓存) 更早，跳过省掉整段缓存扫描
      if (fromLogs && key >= fromLogs) break
      const e = await readCachedDay(key)
      if (cacheSourceIds.some((sourceId) => e?.sources?.[sourceId]?.records?.some((r) => FIELDS.some((f) => r[f] > 0)))) {
        fromCache = key
        break
      }
    }
    const value = [fromLogs, fromCache].filter(Boolean).sort()[0] || null
    // 没找成：有知道的先用着，不记住，下次再找；什么都不知道就是说不准
    if (!complete) return value ?? undefined
    earliestMemo.set(id, { value, at: nowFn().getTime() })
    return value
  }
  const emit = (set, event) => {
    for (const listener of set) {
      try {
        listener(event)
      } catch {
        /* A closed consumer cannot fail a background batch. */
      }
    }
  }
  const publishSnapshot = () => {
    published = { days: new Map(days), cutoff: dataCutoff, revision }
  }
  const enqueue = (fn) => {
    const result = tail.then(async () => {
      const value = await fn()
      // 只在任务成功结束时整体切换已发布快照；任务失败保留上一份快照
      publishSnapshot()
      return value
    })
    tail = result.catch(() => {})
    return result
  }
  function initialize() {
    if (!initialized)
      initialized = (async () => {
        const m = await storage.read('metadata')
        if (m?.schemaVersion === SCHEMA && m.semantics === SEMANTICS) {
          revision = m.revision || 0
          dataCutoff = m.dataCutoff || null
          lastRunAt = m.lastRunAt || null
          earliestDate = m.earliestDate || null
          earliestProbed = Boolean(earliestDate) && m.earliestProbed !== false
          discovered = m.discovered === true && (!background || m.backgroundVersion === 1) &&
            (!extraIds.length || m.sourcesVersion === SOURCES_VERSION)
          for (const key of m.openDays || []) if (validDay(key)) openDays.add(key)
          for (const key of m.waitingDays || []) if (validDay(key)) waitingDays.add(key)
        }
        initializedReady = true
      })()
    return initialized
  }
  const metadata = () => ({
    schemaVersion: SCHEMA,
    semantics: SEMANTICS,
    revision,
    dataCutoff,
    lastRunAt,
    earliestDate,
    ...(earliestProbed ? {} : { earliestProbed: false }),
    discovered,
    openDays: [...openDays],
    ...(waitingDays.size ? { waitingDays: [...waitingDays] } : {}),
    ...(background ? { backgroundVersion: 1 } : {}),
    ...(extraIds.length ? { sourcesVersion: SOURCES_VERSION } : {}),
  })
  function good(entry, key) {
    const dayStartMs = midnight(key).getTime(),
      dayEndMs = midnight(nextDay(key)).getTime()
    if (!(entry?.schemaVersion === SCHEMA && entry.semantics === SEMANTICS && entry.date === key)) return false
    for (const id of sourceIds) {
      const s = entry.sources?.[id]
      // Version-one caches remain valid: missing background / 3.0.0 new sources are supplemented lazily.
      if (supplementary.has(id) && !s) continue
      if (
        !s ||
        !['ready', 'missing', 'failed'].includes(s.status) ||
        typeof s.complete !== 'boolean' ||
        !Array.isArray(s.records)
      )
        return false
      const cutoffMs = Date.parse(s.cutoff)
      if (!Number.isFinite(cutoffMs) || cutoffMs <= dayStartMs || cutoffMs > dayEndMs) return false
      const recordUpperMs = Math.min(dayEndMs, cutoffMs)
      for (const r of s.records) {
        if (typeof r?.model !== 'string') return false
        if (r.provider !== undefined && typeof r.provider !== 'string') return false
        const timestampMs = Date.parse(r.timestamp)
        if (!Number.isFinite(timestampMs) || timestampMs < dayStartMs || timestampMs >= recordUpperMs) return false
        for (const f of FIELDS) if (!Number.isInteger(r[f]) || r[f] < 0) return false
      }
    }
    return true
  }
  async function readCachedDay(key) {
    const entry = await storage.read(key)
    if (!good(entry, key)) return null
    // 中间用旧版打开过，它不认识 waitingDays、会丢掉：从日文件上认回来
    if (!openDays.has(key) && isWaiting(entry)) waitingDays.add(key)
    return entry
  }
  async function loadDay(key) {
    if (days.has(key)) return days.get(key)
    const entry = await readCachedDay(key)
    if (entry) {
      days.set(key, entry)
      return entry
    }
    return null
  }
  const noteEarliest = (day) => {
    if (validDay(day) && (!earliestDate || day < earliestDate)) earliestDate = day
  }
  /** 存盘里最早有用量的一天：日志清掉以后，以前算过的日子还能翻到 */
  async function noteEarliestStored() {
    const stored = await storage.list()
    const legacyDir = path.join(homeDir, '.ai-workbench', 'daily-stats')
    let archived = []
    if (!legacyReadFn) {
      try {
        archived = (await fs.readdir(legacyDir))
          .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
          .map((n) => n.slice(0, 10))
          .sort()
        for (const key of archived) {
          const old = await legacyRead(key)
          if (old?.summary?.total > 0) {
            stored.push(key)
            break
          }
        }
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
    }
    for (const key of stored.sort()) {
      const e = await readCachedDay(key)
      if (e && sourceIds.some((id) => e.sources[id]?.records.some((r) => FIELDS.some((f) => r[f] > 0)))) {
        noteEarliest(key)
        break
      }
    }
    // Old aggregate-only dates remain navigable even if the original sessions were removed.
    if (archived.length) noteEarliest(stored.find((k) => archived.includes(k)))
  }
  async function discover() {
    await initialize()
    if (discovered) return earliestDate
    if (discoveryPromise) return discoveryPromise
    const before = earliestDate
    discoveryPromise = (async () => {
      let primary = { day: null, complete: true }
      if (!earliestProbed) {
        primary = earliestFn ? { day: await earliestFn(), complete: true } : await earliestAmong(SOURCES)
        noteEarliest(primary.day)
        await noteEarliestStored()
        earliestProbed = primary.complete
      } else if (!earliestFn && extraIds.length) {
        // 升级前没读 CLAUDE_CONFIG_DIR / CODEX_HOME：已有最早日也按有效目录再探一次主来源，取更早的（Astra 1-4）
        primary = await earliestAmong(SOURCES)
        noteEarliest(primary.day)
      }
      // 补充来源单独探测：升级前已经记着最早日的，也要看它们是不是更早（3.0.0 计划第 10 节第 4 条）
      const hints = await Promise.allSettled([...supplementary].map(earliestIn))
      for (const hint of hints) noteEarliest(hint.value)
      // Discovery is only a navigation hint. Day scans report the actual failure;
      // keep primary history usable and try the failed hints again next time.
      const complete = primary.complete && hints.every((hint) => hint.status === 'fulfilled')
      if (!complete && !earliestDate) earliestDate = dayKey(nowFn())
      discovered = complete
      // 页面可能已经拿「算过的里面最早的」显示了：找到更早的要叫它重读，才能往前翻月份
      if (before && earliestDate !== before) emit(listeners, changeEvent())
      return earliestDate
    })().finally(() => {
      discoveryPromise = null
      searched = true
    })
    return discoveryPromise
  }
  const recordsOf = (entry, ids = sourceIds) =>
    ids.flatMap((id) => (entry.sources[id]?.status === 'ready' ? entry.sources[id].records : []))
  const hasFailed = (entry) => sourceIds.some((id) => entry?.sources?.[id]?.status === 'failed')
  const hasTokenUsage = (records) => (records || []).some((r) => FIELDS.some((f) => (r[f] || 0) > 0))
  // 有可用数据 = 有效旧总数，或读成功且有用量的来源；有失败且没有可用数据才算整日失败（第 1 轮 1-2）
  const hasUsableData = (entry) =>
    (entry?.legacy?.summary?.total || 0) > 0 ||
    sourceIds.some((id) => entry?.sources?.[id]?.status === 'ready' && hasTokenUsage(entry.sources[id].records))
  const dayFailed = (entry) => hasFailed(entry) && !hasUsableData(entry)
  const failedReasonOf = (id, src) => ({
    code: stableCode(src?.reason),
    path: tildePath(sourceRootPath(id, rootOptions), homeDir),
  })
  const failedSourceEntries = (entry) =>
    sourceIds
      .filter((id) => entry.sources[id]?.status === 'failed')
      .map((id) => ({ id: displaySourceId(id), ...failedReasonOf(id, entry.sources[id]) }))
  const modelsOf = (records) => {
    const models = {}
    for (const [name, model] of aggregateByModel(records || [])) {
      if (model.total > 0)
        models[name] = {
          input: model.input,
          output: model.output,
          cacheRead: model.cacheRead,
          cacheCreate: model.cacheCreate,
          total: model.total,
        }
    }
    return models
  }

  // Legacy data has no reliable source split. Add only the separate background partition at read time.
  function summaryOf(entry, cutoff = new Date(entry.cutoff)) {
    const entryCutoff = Date.parse(entry.cutoff)
    const effective = new Date(Math.min(entryCutoff, cutoff.getTime()))
    // 合格日条目的记录本来都在 entry.cutoff 前；只有快照截止更早的陈旧日文件才需要过滤
    const inCutoff = (records) =>
      effective.getTime() < entryCutoff ? records.filter((r) => Date.parse(r.timestamp) < effective.getTime()) : records
    // 旧账只覆盖三家；补充来源的明细单独加上去，不被旧总数吞掉
    const records = inCutoff(recordsOf(entry, entry.legacy ? sourceIds.filter(id => supplementary.has(id)) : sourceIds))
    const added = buildDailySummary(
      entry.date, aggregateByModel(records), aggregateByProject(records), effective
    )
    if (!entry.legacy) return added
    const merged = mergeDailySummaries([entry.legacy, added])
    const result = buildDailySummary(entry.date, merged.models, merged.projects, effective)
    for (const field of ['total', 'input', 'output', 'cache']) {
      result.summary[field] = (entry.legacy.summary[field] || 0) + added.summary[field]
    }
    return result
  }
  const projected = new WeakMap()
  function projectDay(entry, cutoff = null) {
    const entryCutoff = Date.parse(entry.cutoff)
    const effective = cutoff ? new Date(Math.min(entryCutoff, cutoff.getTime())) : new Date(entryCutoff)
    const needsFilter = effective.getTime() < entryCutoff
    // 整天都要的（几乎都是）只算一次：补这个月时每补一天就要报一次进度，不能每次把前几天重新加一遍
    let day = needsFilter ? null : projected.get(entry)
    if (!day) {
      day = buildDayView(entry, effective, needsFilter)
      if (!needsFilter) projected.set(entry, day)
    }
    return { ...day, cached: Boolean(entry.legacy) || entry.date < dayKey(nowFn()) }
  }
  function buildDayView(entry, effective, needsFilter) {
    const recordsInCutoff = (records) =>
      needsFilter ? records.filter((r) => Date.parse(r.timestamp) < effective.getTime()) : records
    const failedSources = failedSourceEntries(entry)
    const status = dayFailed(entry) ? 'failed' : 'ready'
    const summary = summaryOf(entry, effective)
    // 按工具分的 Token（用量页「按工具」看）；只有旧总数的日子，旧总数单列一项（不带 models）
    const sources = {}
    for (const id of entry.legacy ? sourceIds.filter((i) => supplementary.has(i)) : sourceIds) {
      const src = entry.sources[id]
      if (src?.status !== 'ready') continue
      const models = modelsOf(recordsInCutoff(src.records))
      const total = Object.values(models).reduce((sum, model) => sum + model.total, 0)
      if (total <= 0) continue
      const displayId = displaySourceId(id)
      const existing = sources[displayId]
      if (!existing) {
        sources[displayId] = { total, models }
        continue
      }
      existing.total += total
      for (const [name, model] of Object.entries(models)) {
        const current = existing.models[name]
        if (!current) {
          existing.models[name] = { ...model }
          continue
        }
        for (const field of ['input', 'output', 'cacheRead', 'cacheCreate', 'total']) {
          current[field] = (current[field] || 0) + (model[field] || 0)
        }
      }
    }
    if (entry.legacy?.summary?.total > 0) sources.legacy = { total: entry.legacy.summary.total }
    return {
      status,
      total: summary.summary.total,
      models: summary.models,
      sources,
      failedSources,
      generatedAt: summary.generatedAt,
      ...(entry.legacy ? { legacy: true } : {}),
    }
  }
  /** 这天有哪家的记录还没写完，等着下次刷新 */
  const isWaiting = (entry) => Object.values(entry.sources).some((source) => source?.unfinished === true)
  /** 过去的某天，这一家还在算（读不出的、有记录还没写完等着下次刷新的都不算） */
  const isCounting = (source) => !source || (source.status !== 'failed' && !source.complete && !source.unfinished)
  function pendingSourcesOf(old, key) {
    const past = key < dayKey(nowFn())
    // Old versions can close primary partitions while retaining a missing or partial supplementary partition.
    const pending = new Set(
      [...supplementary].filter((id) => {
        const s = old?.sources[id]
        return !s || (past && isCounting(s))
      })
    )
    // 已过账日的主来源若还残缺（不是失败待重试），也要一起补扫完整，不能带着半截主来源封账
    if (old && past) {
      for (const id of sourceIds) {
        if (supplementary.has(id)) continue
        const s = old.sources[id]
        if (s && isCounting(s)) pending.add(id)
      }
    }
    return pending
  }
  // 和 fillDay 开头「这一天不用动」共用的一套判断；force / retry 或没有合格缓存都要填。
  function needsFill(key, { entry = published.days.get(key), force = false, retry = false, supplement = pendingSourcesOf(entry, key) } = {}) {
    return !entry || force || retry || supplement.size > 0
  }
  function snapshotNeedsFill(snap, key, options = {}) {
    const entry = snap.days.get(key)
    return !entry || needsFill(key, { ...options, entry })
  }
  function snapshotReady(snap, keys, options = {}) {
    return Boolean(snap.cutoff) && keys.every((key) => !snapshotNeedsFill(snap, key, options))
  }
  function effectiveSnapshot(snap, fallbackCutoff) {
    return snap.cutoff ? snap : { days: snap.days, cutoff: new Date(fallbackCutoff).toISOString(), revision: snap.revision }
  }
  const scanDay = createDayScan({
    status,
    scan,
    isIsolated: () => Boolean(resolveScanExecutor()),
    onScan: () => {
      scans++
    },
  })
  async function fillDay(key, cutoff, window, { force = false, retry = false } = {}) {
    const old = await loadDay(key)
    const pending = pendingSourcesOf(old, key)
    if (!needsFill(key, { entry: old, force, retry, supplement: pending })) return false
    const start = midnight(key)
    const end = new Date(Math.min(midnight(nextDay(key)).getTime(), cutoff.getTime()))
    if (end <= start) return false
    const isOver = end.getTime() === midnight(nextDay(key)).getTime()
    const wantedIds = sourceIds.filter((id) => {
      if (old && !force && !retry && old.sources[id] && !pending.has(id)) return false
      // 重试只管读不出的和当时还没写完的，封好的不动
      return !(retry && old?.sources[id] && old.sources[id].status !== 'failed' && !old.sources[id].unfinished)
    })
    const primaryChanged = wantedIds.some((id) => !supplementary.has(id))
    const { sources: scanned, aborted, interrupted } = await scanDay({ ids: wantedIds, old, start, end, isOver, now: cutoff, window })
    if (aborted) return false
    const sources = { ...(old?.sources || {}), ...scanned }
    const entry = {
      schemaVersion: SCHEMA,
      semantics: SEMANTICS,
      date: key,
      cutoff: end.toISOString(),
      revision: revision + 1,
      sources,
    }
    const legacy = old?.legacy || (await legacyRead(key))
    const total = recordsOf(entry, SOURCES).reduce((sum, r) => sum + FIELDS.reduce((s, f) => s + r[f], 0), 0)
    if (hasTokenUsage(recordsOf(entry))) noteEarliest(key)
    // A positive old ledger cannot be reconstructed as zero or guessed into CLI buckets.
    if (
      (old?.legacy && !primaryChanged) || (legacy?.summary?.total > 0 &&
      total < legacy.summary.total &&
      (total === 0 || SOURCES.some((id) => sources[id].status === 'missing')))
    )
      entry.legacy = legacy
    const isSettled = isOver && !interrupted && !isWaiting(entry)
    // 盘上那份已经算到 24 点的，只重试没好的那几家（同 refillPast）
    const isStoredToEnd = interrupted ? Boolean(old) && Date.parse(old.cutoff) >= midnight(nextDay(key)).getTime() : isOver
    const list = isStoredToEnd ? waitingDays : openDays
    // 先记下「这天还要再算」再存这天：存到一半断电也不会漏掉
    if (!isSettled && !list.has(key)) {
      list.add(key)
      await storage.write('metadata', metadata())
    }
    if (interrupted) {
      // 子进程没了、少了一家：页面先看到读出来的，盘上不动，下次刷新接着算；排到最后，别一直挡着其他没算完的日子
      interruptions++
      list.delete(key)
      list.add(key)
    } else await storage.write(key, entry)
    days.set(key, entry)
    for (const other of [openDays, waitingDays]) if (isSettled || other !== list) other.delete(key)
    emit(progressListeners, { date: key, revision: revision + 1, cutoff: end.toISOString() })
    return true
  }
  function dates(start, end, cutoff) {
    if (!validDay(start) || !validDay(end) || end <= start || !Number.isFinite(cutoff.getTime()))
      throw Error('INVALID_RANGE')
    const keys = [],
      upper = Math.min(midnight(end).getTime(), cutoff.getTime())
    for (let time = midnight(start).getTime(); time < upper; time += DAY) keys.push(dayKey(new Date(time)))
    return keys
  }
  /** 一次补数的扫描窗口：里面的天数共用一次列目录 */
  const openWindow = (windowStart) => ({ windowKey: randomUUID(), windowStart, context: createLogScanWindowContext(windowStart), retried: new Set() })
  /** 子进程里同一窗口用完即释放（子进程没启动过时不 fork） */
  function closeWindow({ windowKey }) {
    for (const release of [resolveScanExecutor()?.releaseWindow, releaseDshWindow]) {
      try {
        release?.(windowKey)
      } catch {
        // 子进程已退出，无需释放
      }
    }
  }
  const changeEvent = (extra) => ({ revision, cutoff: dataCutoff, today: dayKey(nowFn()), ...extra })
  /** @param {object} [options] cutoff / force / retry；publish:false 不通知页面；window 用外面开好的窗口；stopIfInterrupted 扫描子进程没了就不再往下算 */
  async function fillRange(start, end, options = {}) {
    await initialize()
    const cutoff = new Date(options.cutoff || dataCutoff || nowFn()),
      keys = dates(start, end, cutoff),
      window = options.window || openWindow(midnight(start))
    const before = interruptions
    let changed = false
    try {
      for (const key of keys) {
        changed = (await fillDay(key, cutoff, window, { force: options.force === true, retry: options.retry === true })) || changed
        if (options.stopIfInterrupted && interruptions > before) break
      }
    } finally {
      if (!options.window) closeWindow(window)
    }
    if (changed) {
      revision++
      if (!dataCutoff) dataCutoff = cutoff.toISOString()
      await storage.write('metadata', metadata())
      if (options.publish !== false) emit(listeners, changeEvent())
    }
    return keys
  }
  function ensureRange(start, end, options) {
    return enqueue(() => fillRange(start, end, options))
  }
  const wantHistory = createHistoryFill({
    // 从头列起：补到一半又有人要更早的日子时，窗口里不会缺那时候的文件
    openWindow: () => openWindow(new Date(0)),
    closeWindow,
    fillDays: async (start, end, window) => {
      await opening
      const before = interruptions
      await ensureRange(start, end, { window, publish: false, stopIfInterrupted: true })
      if (interruptions > before) throw Error('USAGE_SCAN_INTERRUPTED')
    },
    onSlice: () => emit(listeners, changeEvent({ kind: 'history' })),
    onDone: () => emit(listeners, changeEvent()),
    onError: (error) => console.warn(`[usage-statistics] history fill stopped (${failureReason(error)}); will retry on next request`),
    nowMs: () => nowFn().getTime(),
  })
  /** 打开以后把更早的日子也在后台补上：往期、「这张卡最早用到哪天」都要靠它；存过的不重算 */
  async function fillHistory() {
    const first = await discover()
    const today = dayKey(nowFn())
    if (!first || first >= today) return
    const stored = new Set(await storage.list())
    await wantHistory(dates(first, today, nowFn()).filter((key) => !stored.has(key)))
  }
  /** 这个月从哪天算起：最早日找过了就从它算，还没找过先按 1 号 */
  function firstDayOf(month) {
    const first = month + '-01'
    return earliestProbed && earliestDate > first ? earliestDate : first
  }
  const firstRecentDay = (today) => dayKey(new Date(midnight(today).getTime() - (RECENT_DAYS - 1) * DAY))
  /** 今天和前 7 天里已经算好的（会跨到上个月）；整月还没齐，页面也能先看到它们 */
  function recentDays(snap) {
    const today = dayKey(nowFn())
    const ready = {}
    for (let key = today; key >= firstRecentDay(today); key = previousDay(key)) {
      if (!snapshotNeedsFill(snap, key)) ready[key] = projectDay(snap.days.get(key), snap.cutoff ? new Date(snap.cutoff) : null)
    }
    return { today, days: ready }
  }
  function calendarSnapshot(month, taskId, snap = published) {
    const today = dayKey(nowFn()),
      end = nextDay(today),
      cutoffTime = snap.cutoff ? new Date(snap.cutoff).getTime() : nowFn().getTime()
    // 找过了但一条用量都没有：没有哪天可看
    const keys = earliestProbed && !earliestDate
      ? []
      : dates(month + '-01', monthEnd(month), new Date(Math.min(midnight(end).getTime(), cutoffTime))).filter(
          (k) => k >= firstDayOf(month)
        )
    const result = {
      month,
      today,
      earliestDate,
      days: {},
      total: 0,
      complete: true,
      failedDays: 0,
      legacyCacheDays: 0,
      generatedAt: snap.cutoff,
      revision: snap.revision,
      loading: false,
    }
    let processedDays = 0
    for (const key of keys) {
      const e = snap.days.get(key)
      if (!e) {
        result.loading = true
        continue
      }
      const day = projectDay(e, snap.cutoff ? new Date(snap.cutoff) : null)
      result.days[key] = day
      processedDays++
      if (day.status === 'failed') {
        result.failedDays++
        result.complete = false
      } else {
        result.total += day.total
        if (day.legacy) result.legacyCacheDays++
      }
      if (key < today && sourceIds.some((id) => isCounting(e.sources[id]))) result.loading = true
    }
    return { taskId, processedDays, totalDays: keys.length, data: result }
  }
  /** @param {object} params Original month/taskId/retryDate fields. @param {Function} onProgress Original progress projection. @returns {Promise<object>} Month snapshot. */
  async function getCalendar({ month, taskId, retryDate }, onProgress) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > dayKey(nowFn()).slice(0, 7))
      throw Error('INVALID_MONTH')
    if (retryDate && (!validDay(retryDate) || retryDate.slice(0, 7) !== month || retryDate > dayKey(nowFn())))
      throw Error('INVALID_DAY')
    await initialize()
    // 任务进行中的进度只报计数，不带整月 data：半成品不能当完整数据给渲染层。
    // 这个月的另带 recent：今天和前 7 天里已经算准的，页面先拿它显示今天的数
    const progressCounts = () => {
      const working = { days, cutoff: dataCutoff, revision }
      const { processedDays, totalDays } = calendarSnapshot(month, taskId, working)
      const isCurrentMonth = month === dayKey(nowFn()).slice(0, 7)
      onProgress?.({ taskId, processedDays, totalDays, ...(isCurrentMonth ? { recent: recentDays(working) } : {}) })
    }
    const finish = (snap) => {
      const result = calendarSnapshot(month, taskId, snap)
      for (const key of Object.keys(result.data.days)) demand.set(key, nowFn().getTime())
      onProgress?.(result)
      return result.data
    }
    const end = monthEnd(month)
    const isMonthReady = (snap) => firstDayOf(month) < end && snapshotReady(snap, dates(firstDayOf(month), end, new Date(snap.cutoff)))
    progressListeners.add(progressCounts)
    try {
      // 整月都存着：直接给，不等找最早日，也不读盘
      if (!retryDate && earliestDate && published.cutoff && isMonthReady(published)) return finish(published)
      progressCounts()
      if (!discovered) {
        const finding = discover()
        // 找过一遍没找成的，后台接着找，找到更早的会通知；不能让每次翻月都等
        if (searched) finding.catch(() => {})
        else await finding
      }
      if (retryDate)
        await ensureRange(retryDate, nextDay(retryDate), { cutoff: new Date(dataCutoff || nowFn()), retry: true })
      else if (earliestDate && firstDayOf(month) < end) {
        const isReady = () => isMonthReady(effectiveSnapshot(published, dataCutoff || nowFn()))
        if (!isReady()) await opening
        if (!isReady()) await ensureRange(firstDayOf(month), end)
        // 排队时过了零点，截止时间变了：再补一次
        if (!isReady()) await ensureRange(firstDayOf(month), end)
      }
      return finish(effectiveSnapshot(published, dataCutoff || nowFn()))
    } finally {
      progressListeners.delete(progressCounts)
    }
  }
  function projectPlanTokens(id, cycle, snap, keys, before, started) {
    const publishedCutoff = new Date(snap.cutoff)
    const records = []
    for (const key of keys) demand.set(key, nowFn().getTime())
    const recordLimit = Math.min(publishedCutoff.getTime(), midnight(cycle.end).getTime())
    // Claude 卡要同时算上 Crewdeck 模型接入的补充来源
    const planSourceIds = id === 'claude' ? ['claude', 'crewdeck-claude'] : [id]
    let missingSource = true,
      pending = false
    for (const key of keys) {
      const e = snap.days.get(key)
      if (e.legacy) throw Error('SOURCE_UNVERIFIABLE')
      for (const planSourceId of planSourceIds) {
        const s = e.sources[planSourceId]
        if (!s) continue
        if (s.status === 'failed') throw Error('SOURCE_FAILED')
        if (s.status !== 'missing') missingSource = false
        if (key < dayKey(nowFn()) && isCounting(s)) pending = true
        if (s.status !== 'ready') continue
        for (const r of s.records) {
          if (Date.parse(r.timestamp) < recordLimit) records.push({ ...r, source: id })
        }
      }
    }
    return {
      records,
      missingSource,
      pending,
      cutoff: publishedCutoff.toISOString(),
      revision: snap.revision,
      metrics: {
        scans: scans - before,
        cacheHits: scans === before ? keys.length : 0,
        records: records.length,
        elapsedMs: performance.now() - started,
      },
    }
  }
  /** @param {string} id CLI source. @param {object} cycle Trusted ledger range. @returns {Promise<object>} Safe records with shared cutoff. */
  async function getPlanTokens(id, cycle) {
    if (!['claude', 'codex'].includes(id)) throw Error('INVALID_PLAN')
    if (!initializedReady) await initialize()
    if (!validDay(cycle.start) || !validDay(cycle.end) || cycle.end <= cycle.start) throw Error('INVALID_RANGE')
    const snap0 = published
    const requestCutoff = new Date(snap0.cutoff || dataCutoff || nowFn())
    const requestRevision = snap0.cutoff ? snap0.revision : revision
    if (midnight(cycle.start) >= requestCutoff)
      return {
        records: [],
        pending: true,
        cutoff: requestCutoff.toISOString(),
        revision: requestRevision,
        metrics: { scans: 0, cacheHits: 0, records: 0, elapsedMs: 0 },
      }
    const before = scans,
      started = performance.now()
    if (snap0.cutoff) {
      const fastKeys = dates(cycle.start, cycle.end, new Date(snap0.cutoff))
      if (snapshotReady(snap0, fastKeys)) return projectPlanTokens(id, cycle, snap0, fastKeys, before, started)
    }
    await ensureRange(cycle.start, cycle.end, { cutoff: requestCutoff })
    let snap = effectiveSnapshot(published, requestCutoff)
    let keys = dates(cycle.start, cycle.end, new Date(snap.cutoff))
    if (!snapshotReady(snap, keys)) {
      await ensureRange(cycle.start, cycle.end, { cutoff: new Date(snap.cutoff) })
      snap = effectiveSnapshot(published, new Date(snap.cutoff))
      keys = dates(cycle.start, cycle.end, new Date(snap.cutoff))
    }
    return projectPlanTokens(id, cycle, snap, keys, before, started)
  }
  const dayRows = createDayRows({ sourceIds, displaySourceId })
  function projectRangeRecords(start, end, snap, keys, before, started) {
    const publishedCutoff = new Date(snap.cutoff)
    const limit = Math.min(publishedCutoff.getTime(), midnight(end).getTime())
    const today = dayKey(nowFn())
    const records = [],
      failed = new Set(),
      failedReasons = {},
      present = new Set(),
      legacyDays = []
    let pending = false
    for (const key of keys) {
      demand.set(key, nowFn().getTime())
      const e = snap.days.get(key)
      if (!e) continue
      if (e.legacy) legacyDays.push(key)
      for (const id of sourceIds) {
        const src = e.sources[id]
        if (!src) continue
        const displayId = displaySourceId(id)
        if (src.status === 'failed') {
          failed.add(displayId)
          if (!failedReasons[displayId]) failedReasons[displayId] = failedReasonOf(id, src)
        }
        if (src.status !== 'missing') present.add(displayId)
        if (key < today && isCounting(src)) pending = true
      }
      records.push(...dayRows(e, limit))
    }
    return {
      records,
      pending,
      failedSources: [...failed],
      failedReasons,
      legacyDays,
      presentSources: [...present],
      cutoff: publishedCutoff.toISOString(),
      revision: snap.revision,
      metrics: { scans: scans - before, cacheHits: scans === before ? keys.length : 0, records: records.length, elapsedMs: performance.now() - started },
    }
  }
  /**
   * 一段日期里所有来源的用量（套餐归属用），每天按 来源 + 供应商 + 模型 合成几行；同时报出哪些来源失败、哪些天只有旧总数。
   * 返回的行是共用的，只能读不能改。
   * @param {string} start 含 @param {string} end 不含
   * @param {{wait?: boolean, urgent?: boolean}} [options]
   *   wait:false：没算好就先回 pending，缺的日子放到后台补，补好会通知；
   *   urgent:false：要补的话排在启动时那几步后面
   * @returns {Promise<object>}
   */
  async function getRangeRecords(start, end, { wait = true, urgent = true } = {}) {
    if (!initializedReady) await initialize()
    if (!validDay(start) || !validDay(end) || end <= start) throw Error('INVALID_RANGE')
    if (!urgent && !(published.cutoff && snapshotReady(published, dates(start, end, new Date(published.cutoff))))) await opening
    const snap0 = published
    const requestCutoff = new Date(snap0.cutoff || dataCutoff || nowFn())
    const notReady = () => ({
      records: [],
      pending: true,
      failedSources: [],
      failedReasons: {},
      legacyDays: [],
      presentSources: [],
      cutoff: requestCutoff.toISOString(),
      revision: snap0.cutoff ? snap0.revision : revision,
    })
    if (midnight(start) >= requestCutoff) return notReady()
    const before = scans,
      started = performance.now()
    if (snap0.cutoff) {
      const fastKeys = dates(start, end, new Date(snap0.cutoff))
      if (snapshotReady(snap0, fastKeys)) return projectRangeRecords(start, end, snap0, fastKeys, before, started)
    }
    if (!wait) {
      void wantHistory(dates(start, end, requestCutoff).filter((key) => snapshotNeedsFill(snap0, key)))
      return notReady()
    }
    await ensureRange(start, end, { cutoff: requestCutoff })
    let snap = effectiveSnapshot(published, requestCutoff)
    let keys = dates(start, end, new Date(snap.cutoff))
    if (!snapshotReady(snap, keys)) {
      await ensureRange(start, end, { cutoff: new Date(snap.cutoff) })
      snap = effectiveSnapshot(published, new Date(snap.cutoff))
      keys = dates(start, end, new Date(snap.cutoff))
    }
    return projectRangeRecords(start, end, snap, keys, before, started)
  }
  async function readLegacyDay(key, { ensure = false } = {}) {
    if (!validDay(key)) throw Error('INVALID_DAY')
    let entry = null
    if (ensure || background) {
      await ensureRange(key, nextDay(key))
      entry = published.days.get(key) || null
    } else {
      entry = published.days.get(key) || (await readCachedDay(key))
    }
    if (!entry) {
      const legacy = await legacyRead(key)
      return legacy ? { ...legacy, calendarSourceChecked: false } : null
    }
    // 旧日入口也登记 demand，失败来源交给下一次 tick 重试（第 1 轮 1-3）
    demand.set(key, nowFn().getTime())
    if (dayFailed(entry)) {
      if (ensure) throw Error('SOURCE_FAILED')
      return null
    }
    // 部分失败的结果不算已完整核验
    return { ...summaryOf(entry), calendarSourceChecked: !entry.legacy && !hasFailed(entry) }
  }

  /** @returns {Promise<object>} Legacy today's view inputs from the same published source snapshot. */
  async function getTodayAggregates() {
    await initialize()
    const today = dayKey(nowFn()),
      cutoff = new Date(published.cutoff || dataCutoff || nowFn())
    if (cutoff <= midnight(today)) throw Error('STATISTICS_PENDING')
    await ensureRange(today, nextDay(today), { cutoff })
    const snap = effectiveSnapshot(published, cutoff)
    const entry = snap.days.get(today)
    if (dayFailed(entry)) throw Error('SOURCE_FAILED')
    if (entry.legacy)
      return {
        ...mergeDailySummaries([summaryOf(entry)]),
        recordCount: null,
        cutoff: entry.cutoff,
        revision: snap.revision,
        legacy: true,
      }
    const records = recordsOf(entry)
    return {
      models: aggregateByModel(records),
      projects: aggregateByProject(records),
      recordCount: records.length,
      cutoff: snap.cutoff,
      revision: snap.revision,
    }
  }
  /** 把过去还没算完的几天按次序接着算；共用一个窗口，目录只列一次 */
  async function refillPast(keys, cutoff) {
    if (!keys.length) return
    const before = interruptions
    const window = openWindow(midnight([...keys].sort()[0]))
    try {
      for (const key of keys) {
        // 算到过 24 点的只重试没读好的来源：整天重扫会把日志已清理的旧来源清零（3.0.0 计划第 10 节第 2 条）
        const old = await loadDay(key)
        const retry = Boolean(old) && Date.parse(old.cutoff) >= midnight(nextDay(key)).getTime()
        await fillRange(key, nextDay(key), { cutoff, retry, force: !retry, publish: false, window })
        if (interruptions > before) return
      }
    } finally {
      closeWindow(window)
    }
  }
  async function tick() {
    if (ticking) return ticking
    ticking = enqueue(async () => {
      await initialize()
      const cutoff = nowFn(),
        today = dayKey(cutoff),
        open = [...new Set([...openDays, ...waitingDays])].filter((key) => key < today),
        failedClosed = []
      for (const [key, touched] of demand) {
        if (cutoff.getTime() - touched > 600000) {
          demand.delete(key)
          continue
        }
        const e = await loadDay(key)
        if (key < today && e && hasFailed(e) && !open.includes(key) && !failedClosed.includes(key))
          failedClosed.push(key)
      }
      await refillPast([...open, ...failedClosed], cutoff)
      await fillRange(today, nextDay(today), { cutoff, force: true, publish: false })
      dataCutoff = cutoff.toISOString()
      lastRunAt = dataCutoff
      await storage.write('metadata', metadata())
      emit(listeners, { revision, cutoff: dataCutoff, today })
    }).finally(() => {
      ticking = null
    })
    return ticking
  }
  async function preheat(cycles = []) {
    const now = nowFn(),
      today = dayKey(now),
      currentMonth = today.slice(0, 7),
      upper = new Date(Math.min(midnight(nextDay(today)).getTime(), now.getTime())),
      keys = new Set()
    for (const month of [currentMonth, shiftMonth(currentMonth, -1)]) {
      try {
        for (const key of dates(month + '-01', shiftMonth(month, 1) + '-01', upper)) keys.add(key)
      } catch {
        /* 非法日期只跳过这一段的预热 */
      }
    }
    for (const cycle of cycles) {
      if (!cycle?.start || !cycle?.end || !validDay(cycle.start) || !validDay(cycle.end) || cycle.end <= cycle.start) continue
      try {
        for (const key of dates(cycle.start, cycle.end, upper)) keys.add(key)
      } catch {
        /* 单张卡的周期日期坏了不挡别的卡预热 */
      }
    }
    // 只读缓存文件，不扫日志；读到的合格日缓存放进 days，随任务结束发布成快照
    // 小批量并行只读 readCachedDay；整批（含失败）落定后才写 days，避免失败提前退出后迟到读覆盖新结果
    const keyList = [...keys]
    for (let index = 0; index < keyList.length; index += 16) {
      const batchKeys = keyList.slice(index, index + 16)
      const settled = await Promise.allSettled(batchKeys.map((key) => readCachedDay(key)))
      let failure = null
      const loaded = []
      for (let i = 0; i < settled.length; i++) {
        const result = settled[i]
        if (result.status === 'fulfilled') {
          if (result.value) loaded.push([batchKeys[i], result.value])
        } else if (!failure) {
          failure = result.reason
        }
      }
      if (failure) throw failure
      for (const [key, entry] of loaded) if (!days.has(key)) days.set(key, entry)
    }
  }
  function bootstrap(cycles) {
    let finishOpening
    opening = new Promise((resolve) => {
      finishOpening = resolve
    })
    // 没走到那一步就出错了，也不能让别的一直等着
    return open(cycles, finishOpening).finally(finishOpening)
  }
  async function open(cycles, finishOpening) {
    // 兼容两种入参：数组（旧调用）同时用于预热与补填；对象由主进程给出全量预热周期 + 每卡最后一期补填
    const preheatCycles = Array.isArray(cycles) ? cycles : (Array.isArray(cycles?.preheatCycles) ? cycles.preheatCycles : [])
    const tailCycles = Array.isArray(cycles) ? cycles : (Array.isArray(cycles?.cycles) ? cycles.cycles : [])
    await initialize()
    // 先排轻量预热任务并发布快照，让启动时的慢 tick 期间页面能先读上次存下的数
    // 预热失败只放弃本次预热快照，不挡后续 tick / 本月补填 / 每卡最后一期补填照常跑
    try {
      await enqueue(() => preheat(preheatCycles))
    } catch (error) {
      console.warn(`[usage-statistics] preheat failed (${failureReason(error)}); continuing startup without warm snapshot`)
    }
    // 今天第一个算；最早日要翻几千个文件的开头，放到今天后面，和最近几天一起走
    if (!lastRunAt || nowFn().getTime() - Date.parse(lastRunAt) >= 300000) await tick()
    const discovering = discovered ? null : discover()
    // 真正的失败由下面的 await 抛出；这里只是不让它在等别的时变成没人管的报错
    discovering?.catch(() => {})
    const today = dayKey(nowFn())
    const fillFrom = (day) => ensureRange(earliestProbed && earliestDate > day ? earliestDate : day, nextDay(today))
    // 已经知道有用量：先补最近几天。一条都还没见到的，等找完最早日再说，不给新用户写一堆空日子
    if (earliestDate) await fillFrom(firstRecentDay(today))
    // 只补每张卡最后一期，要补的天数少的先补；往期已在预热快照里，不因为预热去扫历史日志
    const latestFirst = tailCycles.filter((c) => c?.start && c?.end).sort((a, b) => (a.start < b.start ? 1 : -1))
    for (const c of latestFirst) await ensureRange(c.start, c.end)
    finishOpening()
    if (discovering) {
      await discovering
      await enqueue(() => storage.write('metadata', metadata()))
    }
    if (earliestDate) {
      await fillFrom(firstRecentDay(today))
      await fillFrom(today.slice(0, 7) + '-01')
    }
    return { lastRunAt, dataCutoff, revision }
  }
  return {
    ensureRange,
    getCalendar,
    getPlanTokens,
    getRangeRecords,
    getTodayAggregates,
    getEarliestDate: discover,
    getSourceEarliestDate,
    readLegacyDay,
    tick,
    bootstrap,
    fillHistory,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    snapshot: () => ({ revision, dataCutoff, lastRunAt, earliestDate, scans, queuedOpenDays: new Set([...openDays, ...waitingDays]).size }),
    async earliestLedgerDay() {
      await initialize()
      for (const key of (await storage.list()).sort()) {
        const e = await readCachedDay(key)
        if (e && (e.legacy?.summary?.total > 0 || recordsOf(e).some((r) => FIELDS.some((f) => r[f] > 0)))) return key
      }
      if (!legacyReadFn) {
        try {
          for (const name of (await fs.readdir(path.join(homeDir, '.ai-workbench', 'daily-stats'))).sort()) {
            const key = name.slice(0, 10)
            if (validDay(key) && (await legacyRead(key))?.summary?.total > 0) return key
          }
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
      }
      return null
    },
  }
}
module.exports = {
  createSharedUsageStatistics,
  createStatisticsStorage,
  setUsageScanIsolatedRunner,
  SCHEMA,
  SEMANTICS,
  SOURCES,
  dayKey,
  nextDay,
}
