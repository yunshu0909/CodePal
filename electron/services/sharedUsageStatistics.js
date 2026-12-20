/**
 * Shared source/day Token statistics for calendars, ranges and subscription costs.
 * - One queue, atomic source-aware snapshots and one published sampling clock.
 * - Reuse the existing scanners and aggregators; queries never refresh cached days.
 * @module services/sharedUsageStatistics
 */
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const {
  aggregateByModel,
  aggregateByProject,
  findEarliestLogDate,
  findEarliestClaudeDate,
  findEarliestCodexDate,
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
const { agyRoots } = require('./usageLogScan/agy')
const { zcodeRoots } = require('./usageLogScan/zcode')
const { kimiRoots } = require('./usageLogScan/kimi')
const { minimaxRoots } = require('./usageLogScan/minimax')
const { failingCrewdeckDshRoot } = require('./usageLogScan/crewdeck')
const { backgroundProjectsDir } = require('../platform/modelPaths')
const {
  claudeProjectsDir,
  codexSessionsDir,
  crewdeckDshSessionsDir,
  crewdeckClaudeProjectsDir,
} = require('../platform/toolPaths')
// 旧账（只有总数的旧版日缓存）覆盖的就是这三家；重建判断只比较它们（3.0.0 计划第 10 节第 3 条）
const SOURCES = ['claude', 'codex', 'dsh'],
  FIELDS = ['input', 'output', 'cacheRead', 'cacheCreate']
// 失败原因只放行稳定错误码，异常文字一律 UNKNOWN（第 1 轮 1-8）
const STABLE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/
const stableCode = (value) => (typeof value === 'string' && STABLE_CODE.test(value) ? value : 'UNKNOWN')
const failureReason = (error) => {
  if (typeof error?.code === 'string' && STABLE_CODE.test(error.code)) return error.code
  if (typeof error?.message === 'string' && STABLE_CODE.test(error.message)) return error.message
  return 'UNKNOWN'
}
const SCHEMA = 1,
  SEMANTICS = `source-day-v1:daily-${DAILY_SUMMARY_SCHEMA_VERSION}`,
  DAY = 86400000,
  EARLIEST_TTL = 3600000,
  // 3.0.0 加了 agy / ZCode / Kimi Code / MiniMax Code；3.0.2 加了 Crewdeck 的
  // crewdeck-dsh / crewdeck-claude 两个补充来源：升级后要重新探测一次最早日
  SOURCES_VERSION = 3
// 补充来源对外仍只显示主来源名：Crewdeck 的 dsh 并进 DeepSeek Harness，claude 并进 Claude Code
const SOURCE_ALIASES = { 'crewdeck-dsh': 'dsh', 'crewdeck-claude': 'claude' }
const displaySourceId = (id) => SOURCE_ALIASES[id] || id
const dayKey = (date) => new Date(new Date(date).getTime() + 8 * 3600000).toISOString().slice(0, 10)
const midnight = (key) => new Date(key + 'T00:00:00+08:00')
const validDay = (key) =>
  typeof key === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(key) &&
  Number.isFinite(midnight(key).getTime()) &&
  dayKey(midnight(key)) === key
const nextDay = (key) => dayKey(new Date(midnight(key).getTime() + DAY))
const shiftMonth = (month, delta) => {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}
const sourcePath = (home, id, env) =>
  id === 'claude'
    ? claudeProjectsDir({ homeDir: home, env })
    : id === 'codex'
      ? codexSessionsDir({ homeDir: home, env })
      : path.join(home, '.dsh', 'sessions')

/** One place for every source's root directory, used for failure reasons and home shortening. */
function sourceRootPath(id, { homeDir, env, platform }) {
  const options = { homeDir, env, platform }
  switch (id) {
    case 'claude': return claudeProjectsDir(options)
    case 'codex': return codexSessionsDir(options)
    case 'dsh': return path.join(homeDir, '.dsh', 'sessions')
    case 'crewdeck-dsh': return failingCrewdeckDshRoot(options)
    case 'crewdeck-claude': return crewdeckClaudeProjectsDir(options)
    case 'agy': return agyRoots(options)[0]
    case 'zcode': return zcodeRoots(options)[0]
    case 'kimi': return kimiRoots(options)[0]
    case 'minimax': return minimaxRoots(options)[0]
    case 'codepal': return backgroundProjectsDir(options)
    default: return path.join(homeDir, '.' + id)
  }
}

/** Replace the home prefix with ~ for short, private failure paths. */
function tildePath(root, homeDir) {
  if (typeof root !== 'string' || !root) return root
  const relative = path.relative(path.resolve(homeDir), path.resolve(root))
  if (relative === '') return '~'
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) return '~/' + relative.split(path.sep).join('/')
  return root
}

/** @param {string} home Tool home root. @returns {object} Atomic versioned disk storage. */
function createStatisticsStorage(home = os.homedir()) {
  const directory = path.join(home, '.ai-workbench', 'source-daily-stats')
  const filename = (key) => {
    if (key !== 'metadata' && !validDay(key)) throw Error('INVALID_DAY')
    return path.join(directory, key + '.json')
  }
  return {
    async read(key) {
      try {
        return JSON.parse(await fs.readFile(filename(key), 'utf8'))
      } catch (e) {
        if (e.code === 'ENOENT' || e instanceof SyntaxError) return null
        throw e
      }
    },
    async write(key, value) {
      await fs.mkdir(directory, { recursive: true })
      const destination = filename(key),
        temp = destination + '.' + randomUUID() + '.tmp'
      try {
        await fs.writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
        await fs.rename(temp, destination)
      } finally {
        await fs.unlink(temp).catch(() => {})
      }
    },
    async list() {
      try {
        return (await fs.readdir(directory))
          .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
          .map((n) => n.slice(0, 10))
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
    },
  }
}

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
  const openDays = new Set(),
    demand = new Map()
  let tail = Promise.resolve(),
    initialized = null,
    initializedReady = false,
    discoveryPromise = null,
    discovered = false,
    earliestDate = null,
    dataCutoff = null,
    revision = 0,
    ticking = null,
    lastRunAt = null,
scans = 0,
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
  const logEarliest =
    sourceEarliestFn ||
    (async (id) => {
      if (id === 'claude') {
        const [mainDate, crewdeckDate] = await Promise.all([
          findEarliestClaudeDate(sourcePath(homeDir, 'claude', toolEnv)).catch(() => null),
          findEarliestClaudeDate(crewdeckClaudeProjectsDir(rootOptions)).catch(() => null),
        ])
        return [mainDate, crewdeckDate].filter(Boolean).sort()[0] || null
      }
      return findEarliestCodexDate(sourcePath(homeDir, 'codex', toolEnv))
    })
  const earliestMemo = new Map()
  // 单来源最早有用量的日期 = min(日志目录最早日, 逐日缓存里该来源最早有 token 的日)；日志被清理后缓存仍能保住历史
  // Claude 的日志探测要逐文件读首行，按小时缓存
  async function getSourceEarliestDate(id) {
    if (!['claude', 'codex'].includes(id)) throw Error('INVALID_PLAN')
    const hit = earliestMemo.get(id)
    if (hit && nowFn().getTime() - hit.at < EARLIEST_TTL) return hit.value
    await initialize()
    let fromLogs = null
    try {
      const value = await logEarliest(id)
      fromLogs = validDay(value) ? value : null
    } catch {
      /* Unreadable logs only lose the log-side hint. */
    }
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
          discovered = m.discovered === true && (!background || m.backgroundVersion === 1) &&
            (!extraIds.length || m.sourcesVersion === SOURCES_VERSION)
          for (const key of m.openDays || []) if (validDay(key)) openDays.add(key)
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
    discovered,
    openDays: [...openDays],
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
    return good(entry, key) ? entry : null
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
  async function discover() {
    await initialize()
    if (discovered) return earliestDate
    if (discoveryPromise) return discoveryPromise
    discoveryPromise = (async () => {
      if (!earliestDate) {
        earliestDate = await (earliestFn || (() => findEarliestLogDate({ homeDir, env: toolEnv })))()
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
            earliestDate = !earliestDate || key < earliestDate ? key : earliestDate
            break
          }
        }
        // Old aggregate-only dates remain navigable even if the original sessions were removed.
        if (archived.length) {
          const key = stored.find((k) => archived.includes(k))
          if (key) earliestDate = !earliestDate || key < earliestDate ? key : earliestDate
        }
      }
      // 升级前没读 CLAUDE_CONFIG_DIR / CODEX_HOME：已有最早日也按有效目录再探一次主来源，取更早的（Astra 1-4）
      if (!earliestFn && earliestDate && extraIds.length) {
        try {
          const primary = await findEarliestLogDate({ homeDir, env: toolEnv })
          if (validDay(primary) && primary < earliestDate) earliestDate = primary
        } catch {
          /* 只是导航提示，读不了不挡 */
        }
      }
      let backgroundHintFailed = false
      if (background) {
        try {
          const first = await background.earliest()
          if (validDay(first) && (!earliestDate || first < earliestDate)) earliestDate = first
        } catch {
          // Discovery is only a navigation hint. Day scans report the actual failure;
          // keep primary history usable and try the background hint again next time.
          backgroundHintFailed = true
          if (!earliestDate) earliestDate = dayKey(nowFn())
        }
      }
      // 新来源单独探测：升级前已经记着最早日的，也要看新来源是不是更早（3.0.0 计划第 10 节第 4 条）
      for (const id of extraIds) {
        try {
          const first = await extraSources[id].earliest()
          if (validDay(first) && (!earliestDate || first < earliestDate)) earliestDate = first
        } catch {
          backgroundHintFailed = true
          if (!earliestDate) earliestDate = dayKey(nowFn())
        }
      }
      discovered = !backgroundHintFailed
      return earliestDate
    })().finally(() => {
      discoveryPromise = null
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
  function projectDay(entry, cutoff = null) {
    const entryCutoff = Date.parse(entry.cutoff)
    const effective = cutoff ? new Date(Math.min(entryCutoff, cutoff.getTime())) : new Date(entryCutoff)
    const needsFilter = effective.getTime() < entryCutoff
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
      cached: Boolean(entry.legacy) || entry.date < dayKey(nowFn()),
      generatedAt: summary.generatedAt,
      ...(entry.legacy ? { legacy: true } : {}),
    }
  }
  function pendingSourcesOf(old, key) {
    const past = key < dayKey(nowFn())
    // Old versions can close primary partitions while retaining a missing or partial supplementary partition.
    const pending = new Set(
      [...supplementary].filter((id) => {
        const s = old?.sources[id]
        return !s || (s.status !== 'failed' && past && s.complete === false)
      })
    )
    // 已过账日的主来源若还残缺（不是失败待重试），也要一起补扫完整，不能带着半截主来源封账
    if (old && past) {
      for (const id of sourceIds) {
        if (supplementary.has(id)) continue
        const s = old.sources[id]
        if (s && s.status !== 'failed' && s.complete === false) pending.add(id)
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
  async function fillDay(key, cutoff, context, { force = false, retry = false, windowKey = null, windowStart = null } = {}) {
    const old = await loadDay(key)
    const pending = pendingSourcesOf(old, key)
    if (!needsFill(key, { entry: old, force, retry, supplement: pending })) return false
    const end = new Date(Math.min(midnight(nextDay(key)).getTime(), cutoff.getTime()))
    if (end <= midnight(key)) return false
    const sources = { ...(old?.sources || {}) }
    let primaryChanged = false
    let abortedByDispose = false
    for (const id of sourceIds) {
      if (old && !force && !retry && old.sources[id] && !pending.has(id)) continue
      if (retry && old?.sources[id] && old.sources[id].status !== 'failed') continue
      if (!supplementary.has(id)) primaryChanged = true
      try {
        const exists = await status(id)
        if (exists !== 'missing') scans++
        const raw =
          exists === 'missing'
            ? []
            : await scan(id, midnight(key), end, {
                windowContext: context,
                strictScan: true,
                windowKey,
                windowStart,
              })
        if (!Array.isArray(raw)) throw Error('INVALID_SCAN_RESULT')
        const records = raw
          .filter(
            (r) =>
              new Date(r.timestamp).getTime() >= midnight(key).getTime() &&
              new Date(r.timestamp).getTime() < end.getTime()
          )
          .map((r) => ({
            timestamp: new Date(r.timestamp).toISOString(),
            model: typeof r.model === 'string' ? r.model : 'unknown',
            project: typeof r.project === 'string' ? r.project : '未知项目',
            // 渠道依据（供应商）一路带进缓存，套餐归属要用（3.0.0 计划第 10 节第 5 条）
            ...(typeof r.provider === 'string' && r.provider.trim() ? { provider: r.provider.trim().slice(0, 64) } : {}),
            ...Object.fromEntries(
              FIELDS.map((f) => [
                f,
                typeof r[f] === 'number' && Number.isFinite(r[f]) ? Math.max(0, Math.floor(r[f])) : 0,
              ])
            ),
          }))
        sources[id] = {
          status: exists === 'missing' ? 'missing' : 'ready',
          records,
          cutoff: end.toISOString(),
          complete: end.getTime() === midnight(nextDay(key)).getTime(),
        }
      } catch (error) {
        // 应用退出时子进程被 dispose 打断：不把正常来源写成 failed 落盘，保留旧缓存下次启动重扫
        if (error?.disposed === true) {
          abortedByDispose = true
          break
        }
        // 记下稳定的失败错误码（不存异常文字/路径），排查时能区分权限、格式、超时等
        const reason = failureReason(error)
        const previous = old?.sources[id]?.status === 'ready' ? old.sources[id] : old?.sources[id]?.lastSuccess
        sources[id] = {
          status: 'failed',
          reason,
          records: [],
          cutoff: end.toISOString(),
          complete: false,
          ...(previous ? { lastSuccess: previous } : {}),
        }
      }
    }
    if (abortedByDispose) return false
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
    if (recordsOf(entry).some(r => FIELDS.some(f => r[f] > 0)) && (!earliestDate || key < earliestDate)) earliestDate = key
    // A positive old ledger cannot be reconstructed as zero or guessed into CLI buckets.
    if (
      (old?.legacy && !primaryChanged) || (legacy?.summary?.total > 0 &&
      total < legacy.summary.total &&
      (total === 0 || SOURCES.some((id) => sources[id].status === 'missing')))
    )
      entry.legacy = legacy
    await storage.write(key, entry)
    days.set(key, entry)
    if (end.getTime() < midnight(nextDay(key)).getTime()) openDays.add(key)
    else openDays.delete(key)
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
  async function fillRange(start, end, options = {}) {
    await initialize()
    const cutoff = new Date(options.cutoff || dataCutoff || nowFn()),
      keys = dates(start, end, cutoff),
      windowStart = midnight(start),
      context = createLogScanWindowContext(windowStart),
      windowKey = randomUUID()
    let changed = false
    try {
      for (const key of keys)
        changed =
          (await fillDay(key, cutoff, context, {
            force: options.force === true,
            retry: options.retry === true,
            windowKey,
            windowStart,
          })) || changed
    } finally {
      // 子进程里同一窗口上下文用完即释放（子进程没启动过时不 fork）
      const executor = resolveScanExecutor()
      if (typeof executor?.releaseWindow === 'function') {
        try {
          executor.releaseWindow(windowKey)
        } catch {
          // 子进程已退出，无需释放
        }
      }
    }
    if (changed) {
      revision++
      if (!dataCutoff) dataCutoff = cutoff.toISOString()
      await storage.write('metadata', metadata())
      if (options.publish !== false) emit(listeners, { revision, cutoff: dataCutoff, today: dayKey(nowFn()) })
    }
    return keys
  }
  function ensureRange(start, end, options) {
    return enqueue(() => fillRange(start, end, options))
  }
  function calendarSnapshot(month, taskId, snap = published) {
    const today = dayKey(nowFn()),
      end = nextDay(today),
      monthEnd = dayKey(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) - 8 * 3600000)),
      cutoffTime = snap.cutoff ? new Date(snap.cutoff).getTime() : nowFn().getTime()
    const keys = earliestDate
      ? dates(month + '-01', monthEnd, new Date(Math.min(midnight(end).getTime(), cutoffTime))).filter(
          (k) => k >= earliestDate
        )
      : []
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
      if (key < today && sourceIds.some((id) => !e.sources[id]?.complete && e.sources[id]?.status !== 'failed'))
        result.loading = true
    }
    return { taskId, processedDays, totalDays: keys.length, data: result }
  }
  /** @param {object} params Original month/taskId/retryDate fields. @param {Function} onProgress Original progress projection. @returns {Promise<object>} Month snapshot. */
  async function getCalendar({ month, taskId, retryDate }, onProgress) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > dayKey(nowFn()).slice(0, 7))
      throw Error('INVALID_MONTH')
    if (retryDate && (!validDay(retryDate) || retryDate.slice(0, 7) !== month || retryDate > dayKey(nowFn())))
      throw Error('INVALID_DAY')
    if (!discovered) await discover()
    // 任务进行中的进度只报计数、不带 data，半成品不能当完整数据给渲染层
    const progressCounts = () => {
      const snapshot = calendarSnapshot(month, taskId, { days, cutoff: dataCutoff, revision })
      onProgress?.({ taskId: snapshot.taskId, processedDays: snapshot.processedDays, totalDays: snapshot.totalDays })
    }
    progressListeners.add(progressCounts)
    try {
      if (!retryDate && earliestDate) {
        const start = month + '-01' > earliestDate ? month + '-01' : earliestDate
        const end = dayKey(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) - 8 * 3600000))
        const snap = published
        if (start < end && snap.cutoff && snapshotReady(snap, dates(start, end, new Date(snap.cutoff)))) {
          const result = calendarSnapshot(month, taskId, snap)
          onProgress?.(result)
          for (const key of Object.keys(result.data.days)) demand.set(key, nowFn().getTime())
          onProgress?.(result)
          return result.data
        }
      }
      progressCounts()
      if (retryDate)
        await ensureRange(retryDate, nextDay(retryDate), { cutoff: new Date(dataCutoff || nowFn()), retry: true })
      else if (earliestDate) {
        const start = month + '-01' > earliestDate ? month + '-01' : earliestDate
        const end = dayKey(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) - 8 * 3600000))
        if (start < end) {
          await ensureRange(start, end)
          let snap = effectiveSnapshot(published, dataCutoff || nowFn())
          if (!snapshotReady(snap, dates(start, end, new Date(snap.cutoff)))) {
            await ensureRange(start, end)
            snap = effectiveSnapshot(published, dataCutoff || nowFn())
          }
        }
      }
      const snap = effectiveSnapshot(published, dataCutoff || nowFn())
      const finalSnap = calendarSnapshot(month, taskId, snap)
      for (const key of Object.keys(finalSnap.data.days)) demand.set(key, nowFn().getTime())
      onProgress?.(finalSnap)
      return finalSnap.data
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
        if (key < dayKey(nowFn()) && !s.complete) pending = true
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
        if (key < today && !src.complete && src.status !== 'failed') pending = true
        if (src.status !== 'ready') continue
        for (const r of src.records) if (Date.parse(r.timestamp) < limit) records.push({ ...r, source: displayId })
      }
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
   * 一段日期里所有来源的明细（套餐归属用）。每条带 source；同时报出哪些来源失败、哪些天只有旧总数。
   * @param {string} start 含 @param {string} end 不含
   * @returns {Promise<object>}
   */
  async function getRangeRecords(start, end) {
    if (!initializedReady) await initialize()
    if (!validDay(start) || !validDay(end) || end <= start) throw Error('INVALID_RANGE')
    const snap0 = published
    const requestCutoff = new Date(snap0.cutoff || dataCutoff || nowFn())
    const requestRevision = snap0.cutoff ? snap0.revision : revision
    if (midnight(start) >= requestCutoff)
      return {
        records: [],
        pending: true,
        failedSources: [],
        failedReasons: {},
        legacyDays: [],
        presentSources: [],
        cutoff: requestCutoff.toISOString(),
        revision: requestRevision,
      }
    const before = scans,
      started = performance.now()
    if (snap0.cutoff) {
      const fastKeys = dates(start, end, new Date(snap0.cutoff))
      if (snapshotReady(snap0, fastKeys)) return projectRangeRecords(start, end, snap0, fastKeys, before, started)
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
  async function tick() {
    if (ticking) return ticking
    ticking = enqueue(async () => {
      await initialize()
      const cutoff = nowFn(),
        today = dayKey(cutoff),
        open = [...openDays].filter((key) => key < today),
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
      for (const key of open.sort()) await fillRange(key, nextDay(key), { cutoff, force: true, publish: false })
      // 已封账的日子只重试失败的来源：整天重扫会把日志已清理的旧来源清零（3.0.0 计划第 10 节第 2 条）
      for (const key of failedClosed.sort()) await fillRange(key, nextDay(key), { cutoff, retry: true, publish: false })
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
  async function bootstrap(cycles = []) {
    // 兼容两种入参：数组（旧调用）同时用于预热与补填；对象由主进程给出全量预热周期 + 每卡最后一期补填
    const preheatCycles = Array.isArray(cycles) ? cycles : (Array.isArray(cycles?.preheatCycles) ? cycles.preheatCycles : [])
    const tailCycles = Array.isArray(cycles) ? cycles : (Array.isArray(cycles?.cycles) ? cycles.cycles : [])
    await discover()
    // 先排轻量预热任务并发布快照，让启动时的慢 tick 期间页面能先读上次存下的数
    // 预热失败只放弃本次预热快照，不挡后续 tick / 本月补填 / 每卡最后一期补填照常跑
    try {
      await enqueue(() => preheat(preheatCycles))
    } catch (error) {
      console.warn(`[usage-statistics] preheat failed (${failureReason(error)}); continuing startup without warm snapshot`)
    }
    if (!lastRunAt || nowFn().getTime() - Date.parse(lastRunAt) >= 300000) await tick()
    const today = dayKey(nowFn())
    if (earliestDate) {
      const start = today.slice(0, 7) + '-01' > earliestDate ? today.slice(0, 7) + '-01' : earliestDate
      await ensureRange(start, nextDay(today))
    }
    // 只补每张卡最后一期；往期已在预热快照里，不因为预热去扫历史日志
    for (const c of tailCycles) if (c?.start && c?.end) await ensureRange(c.start, c.end)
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
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    snapshot: () => ({ revision, dataCutoff, lastRunAt, earliestDate, scans, queuedOpenDays: openDays.size }),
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
