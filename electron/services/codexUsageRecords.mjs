/**
 * Codex 用量事件归属：后端和备用前端共用的无 I/O 解析器。
 * - 累计快照先求新增量，再按事件时间和当时的模型归属。
 * - 保留旧扫描器的累计高水位与 fork 回放兼容规则。
 * @module electron/services/codexUsageRecords
 */
const REPLAY_WINDOW_MS = 5000
const number = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0

/**
 * 会话 id：文件名末尾的 uuid；同一个会话可能拆成几份文件，累计数要接着算
 * @param {string} filePath - 日志文件
 * @returns {string}
 */
export function codexSessionIdOf(filePath) {
  const stem = String(filePath || '').split(/[\\/]/).pop().replace(/\.jsonl$/i, '')
  return (stem.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)?.[1] || stem).toLowerCase()
}

/**
 * 从完整日志构造逐事件用量记录；不把后续模型追溯应用到旧用量。
 * @param {Array<{path:string,lines:string[]}>} files - 日志文件
 * @param {Date} start - 含边界
 * @param {Date} end - 不含边界
 * @returns {Array<object>} 用量记录；sessionKey 是哪个会话的：累计数按会话往下减，重扫时要按会话对
 */
export function collectCodexUsageRecords(files, start, end) {
  return collectCodexUsageByFile(files, start, end).flat()
}

/**
 * 同上，按文件分开给（顺序同传入的文件）
 * @param {Array<{path:string,lines:string[]}>} files - 日志文件
 * @param {Date} start - 含边界
 * @param {Date} end - 不含边界
 * @returns {Array<Array<object>>}
 */
export function collectCodexUsageByFile(files, start, end) {
  const sessions = new Map()
  return (files || []).map((file) => {
    const records = []
    const id = codexSessionIdOf(file.path)
    const state = sessions.get(id) || { input: 0, output: 0, cache: 0, model: 'codex', project: '未知项目', provider: null, fork: false, firstTime: null }
    sessions.set(id, state)
    // file.events 由窗口上下文缓存（同一文件在同一次查询里只解析一次 JSON）；
    // 没有缓存时退回逐行解析，保证单次调用路径语义不变。
    const events = Array.isArray(file.events)
      ? file.events
      : (file.lines || []).map((line) => { try { return JSON.parse(line) } catch { return null } })
    for (const data of events) {
      if (!data) continue
      if (data.type === 'turn_context') {
        if (typeof data.payload?.model === 'string' && data.payload.model.trim()) state.model = data.payload.model
        if (typeof data.payload?.cwd === 'string') state.project = data.payload.cwd.split(/[\\/]/).filter(Boolean).pop() || '未知项目'
      }
      if (data.type === 'session_meta' && data.payload?.forked_from_id) state.fork = true
      if (data.type === 'session_meta' && typeof data.payload?.model_provider === 'string' && data.payload.model_provider.trim()) state.provider = data.payload.model_provider.trim().slice(0, 64)
      if (data.type !== 'event_msg' || data.payload?.type !== 'token_count') continue
      const usage = data.payload.info?.total_token_usage
      const timestamp = new Date(data.timestamp)
      if (!usage || !data.timestamp || Number.isNaN(timestamp.getTime())) continue
      if (state.firstTime === null) state.firstTime = timestamp.getTime()
      // 高水位兼容既有去重行为：重复或倒退的累计量不产生额外费用。
      // 计数器 reset 的完整证据处理属于独立 Agent 账本任务。
      const input = Math.max(state.input, number(usage.input_tokens))
      const output = Math.max(state.output, number(usage.output_tokens))
      const cache = Math.max(state.cache, Math.min(number(usage.cached_input_tokens), number(usage.input_tokens)))
      const addedCache = Math.min(input - state.input, cache - state.cache)
      const record = {
        timestamp, model: state.model, project: state.project, sessionKey: `codex:${id}`,
        input: Math.max(0, input - state.input - addedCache),
        output: output - state.output, cacheRead: addedCache, cacheCreate: 0,
        ...(state.provider ? { provider: state.provider } : {}),
      }
      state.input = input; state.output = output; state.cache = cache
      if (state.fork && timestamp.getTime() - state.firstTime < REPLAY_WINDOW_MS) continue
      if (timestamp < start || timestamp >= end) continue
      if (record.input + record.output + record.cacheRead > 0) records.push(record)
    }
    return records
  })
}
