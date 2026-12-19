/**
 * 用量记录归到哪个套餐（3.0.0 计划第 3 节与第 10 节第 5、6 条）。
 * - 渠道 = 来源（哪个工具）+ 供应商。记录自带 provider 就用它，没有就按模型名推断。
 * - 每个套餐有一组规则 {source?, provider?, modelPrefix?}；最具体的规则赢；两个套餐一样具体 → 待确认。
 * - CodePal 后台调用（source=codepal）里按量和套餐分不开：只有规则点名 source=codepal 才归，否则有套餐想要它就进待确认。
 * - 纯函数，不读文件、不读配置；查询时算，不写进缓存，所以改规则后历史跟着重新归属。
 * @module services/plan/planRouting
 */

/** 供应商家族关键词，按顺序匹配（先具体后宽泛） */
const FAMILY_KEYWORDS = [
  ['baiduqianfan', ['baiduqianfan', 'qianfan', 'baidubce', 'baidu']],
  ['zhipu', ['zhipu', 'bigmodel', 'z-ai', 'zai', 'glm']],
  ['moonshot', ['moonshot', 'kimi']],
  ['minimax', ['minimax', 'minimaxi']],
  ['bailian', ['bailian', 'dashscope', 'aliyun', 'alibaba', 'qwen']],
  ['volcengine', ['volcengine', 'volces', 'ark', 'doubao', 'bytedance']],
  ['deepseek', ['deepseek']],
  ['google', ['google', 'gemini', 'antigravity']],
  ['anthropic', ['anthropic', 'claude']],
  ['openai', ['openai', 'chatgpt']],
]

/** 只有点名才归的来源（按量和套餐用同一模型、同一目录，日志分不开） */
const EXPLICIT_ONLY_SOURCES = new Set(['codepal'])

/** @param {unknown} value @returns {string} 小写、去首尾空白 */
const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

/**
 * 供应商标识 → 家族（例：deepseek-official → deepseek，zhipu-coding-plan → zhipu）。不认识的原样返回。
 * @param {unknown} provider
 * @returns {string}
 */
function providerFamily(provider) {
  const id = lower(provider)
  if (!id) return ''
  const tokens = id.split(/[^a-z0-9]+/).filter(Boolean)
  for (const [family, words] of FAMILY_KEYWORDS) {
    if (words.some((word) => id === word || tokens.includes(word) || (word.length >= 5 && id.includes(word)))) return family
  }
  return id
}

/**
 * 模型名 → 供应商家族（记录没带 provider 时用）。带「供应商/模型」前缀的取前缀。
 * @param {unknown} model
 * @returns {string} 家族；认不出返回 ''
 */
function familyFromModel(model) {
  const name = lower(model)
  if (!name) return ''
  if (name.includes('/')) return providerFamily(name.split('/')[0])
  const compact = name.replace(/\s+/g, '-')
  if (/^claude|^(opus|sonnet|haiku|fable|mythos)\b/.test(compact)) return 'anthropic'
  if (/^(gpt|o\d|codex|chatgpt)/.test(compact)) return 'openai'
  if (/^gemini/.test(compact)) return 'google'
  if (/^glm|^chatglm/.test(compact)) return 'zhipu'
  if (/^kimi|^moonshot|^k\d/.test(compact)) return 'moonshot'
  if (/^minimax|^abab/.test(compact)) return 'minimax'
  if (/^deepseek/.test(compact)) return 'deepseek'
  if (/^qwen|^qwq/.test(compact)) return 'bailian'
  if (/^doubao/.test(compact)) return 'volcengine'
  return ''
}

/** 每个来源的固定供应商（工具只连自家时） */
const SOURCE_FAMILY = { agy: 'google', kimi: 'moonshot', minimax: 'minimax' }

/**
 * 一条记录的渠道。
 * - provider 字段优先；其次来源固定的家族；再按模型名推断。
 * - Codex 旧缓存没有 provider：模型是 GPT 系就算 openai（3.0.0 前 Codex 卡就是这么算的），否则按模型名推断。
 * @param {{source: string, provider?: string, model?: string}} record
 * @returns {{source: string, provider: string}} provider 为家族名；认不出为 'unknown'
 */
function channelOf(record) {
  const source = lower(record?.source) || 'unknown'
  const provider =
    providerFamily(record?.provider) || SOURCE_FAMILY[source] || familyFromModel(record?.model) || 'unknown'
  return { source, provider }
}

/** @param {object} rule @returns {number} 规则具体程度（写了几项） */
const specificity = (rule) => ['source', 'provider', 'modelPrefix'].filter((k) => typeof rule?.[k] === 'string' && rule[k]).length

/**
 * @param {object} rule
 * @param {{source: string, provider: string}} channel
 * @param {string} modelKey 小写模型名
 * @returns {boolean}
 */
function ruleMatches(rule, channel, modelKey) {
  if (!rule || specificity(rule) === 0) return false
  if (rule.source && lower(rule.source) !== channel.source) return false
  if (rule.provider && providerFamily(rule.provider) !== channel.provider) return false
  if (rule.modelPrefix && !modelKey.startsWith(lower(rule.modelPrefix))) return false
  // 只点名才归的来源：规则没写 source 就不算命中，交给下面判断「待确认」
  if (EXPLICIT_ONLY_SOURCES.has(channel.source) && !rule.source) return false
  return true
}

/**
 * 一条记录归到哪。
 * @param {object} record 带 source 的用量记录
 * @param {Array<{id: string, routes: Array<object>}>} plans 按界面顺序
 * @returns {{planId: string|null, status: 'plan'|'unassigned'|'ambiguous', channel: {source: string, provider: string}}}
 */
function routeRecord(record, plans) {
  const channel = channelOf(record)
  const modelKey = lower(record?.model)
  let best = 0
  let winners = []
  for (const plan of plans || []) {
    let score = 0
    for (const rule of plan.routes || []) if (ruleMatches(rule, channel, modelKey)) score = Math.max(score, specificity(rule))
    if (score > best) {
      best = score
      winners = [plan.id]
    } else if (score && score === best) winners.push(plan.id)
  }
  if (winners.length === 1) return { planId: winners[0], status: 'plan', channel }
  if (winners.length > 1) return { planId: null, status: 'ambiguous', channel }
  if (EXPLICIT_ONLY_SOURCES.has(channel.source)) {
    // 有套餐按供应商想要它，但日志分不清是套餐还是按量 → 待确认
    const wanted = (plans || []).some((plan) =>
      (plan.routes || []).some((rule) => specificity(rule) && !rule.source && ruleMatches({ ...rule, source: channel.source }, channel, modelKey))
    )
    if (wanted) return { planId: null, status: 'ambiguous', channel }
  }
  return { planId: null, status: 'unassigned', channel }
}

/**
 * @param {Array<object>} records
 * @param {Array<{id: string, routes: Array<object>}>} plans
 * @returns {{byPlan: Map<string, Array<object>>, unassigned: Array<object>, ambiguous: Array<object>}}
 */
function routeRecords(records, plans) {
  const byPlan = new Map((plans || []).map((plan) => [plan.id, []]))
  const unassigned = []
  const ambiguous = []
  for (const record of records || []) {
    const routed = routeRecord(record, plans)
    const tagged = { ...record, channel: `${routed.channel.source}:${routed.channel.provider}` }
    if (routed.status === 'plan') byPlan.get(routed.planId).push(tagged)
    else if (routed.status === 'ambiguous') ambiguous.push(tagged)
    else unassigned.push(tagged)
  }
  return { byPlan, unassigned, ambiguous }
}

/**
 * 一个套餐的规则可能用到哪些来源（判断某来源失败/旧账时会不会影响这张卡）。
 * @param {{routes: Array<object>}} plan
 * @param {string[]} allSources
 * @returns {string[]}
 */
function sourcesOfPlan(plan, allSources) {
  const set = new Set()
  for (const rule of plan?.routes || []) {
    if (!specificity(rule)) continue
    if (rule.source) set.add(lower(rule.source))
    else for (const id of allSources) if (!EXPLICIT_ONLY_SOURCES.has(id)) set.add(id)
  }
  return [...set]
}

module.exports = { providerFamily, familyFromModel, channelOf, routeRecord, routeRecords, sourcesOfPlan, EXPLICIT_ONLY_SOURCES }
