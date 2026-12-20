/**
 * 用量记录归到哪个套餐（3.0.0 计划第 3 节与第 10 节第 5、6 条；Astra 第 1 轮 1-5～1-8 修订）。
 * - 渠道 = 来源（哪个工具）+ 供应商。记录自带 provider 就用它（原样保留），没有就按来源或模型名推断。
 * - 每个套餐有一组规则 {source?, provider?, modelPrefix?, pinned?}：
 *   · provider 写的是家族名（zhipu、openai…）按家族匹配；写的是具体标识（zhipu-coding-plan、openai-partner…）只精确匹配；
 *   · pinned 是用户在「未归套餐」里手动「归到」的渠道，优先于一切自动规则；
 *   · 其余最具体的规则赢；两个套餐一样具体 → 待确认。
 * - 分不清的记录默认进待确认，只有规则点名来源才归：
 *   · CodePal 后台调用（source=codepal）：按量和套餐用同一模型、同一目录；
 *   · 没带 provider 的 dsh 旧记录：dsh 能连多家（官方、千帆…），只凭模型名分不出。
 * - 纯函数，不读文件、不读配置；查询时算，不写进缓存，所以改规则后历史跟着重新归属。
 * @module services/plan/planRouting
 */

/** 认识的供应商标识 → 家族。只认整串（不按子串猜），没列的标识就是它自己，不会被并进别家 */
const PROVIDER_ALIASES = {
  anthropic: 'anthropic', claude: 'anthropic',
  openai: 'openai', chatgpt: 'openai',
  google: 'google', gemini: 'google', antigravity: 'google',
  zhipu: 'zhipu', zhipuai: 'zhipu', bigmodel: 'zhipu', zai: 'zhipu', 'z-ai': 'zhipu', glm: 'zhipu', 'zhipu-coding-plan': 'zhipu', 'zhipu-api': 'zhipu',
  moonshot: 'moonshot', moonshotai: 'moonshot', kimi: 'moonshot', 'kimi-for-coding': 'moonshot', 'kimi-code': 'moonshot',
  minimax: 'minimax', minimaxi: 'minimax', 'minimax-plan': 'minimax', 'minimax-api': 'minimax',
  bailian: 'bailian', dashscope: 'bailian', aliyun: 'bailian', alibaba: 'bailian', qwen: 'bailian',
  volcengine: 'volcengine', volces: 'volcengine', ark: 'volcengine', doubao: 'volcengine',
  baiduqianfan: 'baiduqianfan', qianfan: 'baiduqianfan', baidubce: 'baiduqianfan', baidu: 'baiduqianfan',
  deepseek: 'deepseek', 'deepseek-official': 'deepseek', 'deepseek-api': 'deepseek',
}

/** 家族名本身（规则里写这些就按家族匹配） */
const FAMILIES = new Set(Object.values(PROVIDER_ALIASES))

/** 只有点名才归、否则进待确认的来源 */
const EXPLICIT_ONLY_SOURCES = new Set(['codepal'])
/** 没带 provider 时只凭模型名分不出渠道、进待确认的来源 */
const NEEDS_PROVIDER_SOURCES = new Set(['dsh'])

/** @param {unknown} value @returns {string} 小写、去首尾空白 */
const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

/**
 * 模型名归一：小写，空格和点换成短横（Claude 的显示名 "Claude Sonnet 5.5" → "claude-sonnet-5-5"）。
 * 规则里的 modelPrefix 用同一套归一再比较（1-7）。
 * @param {unknown} model @returns {string}
 */
const modelKey = (model) => lower(model).replace(/[\s.]+/g, '-')

/**
 * 供应商标识 → 家族。认识的整串映射，不认识的原样返回（例：openai-partner 还是 openai-partner）。
 * @param {unknown} provider @returns {string}
 */
function providerFamily(provider) {
  const id = lower(provider)
  return id ? PROVIDER_ALIASES[id] || id : ''
}

/**
 * 模型名 → 供应商家族（记录没带 provider 时用）。带「供应商/模型」前缀的取前缀。
 * @param {unknown} model @returns {string} 家族；认不出返回 ''
 */
function familyFromModel(model) {
  const name = lower(model)
  if (!name) return ''
  if (name.includes('/')) return providerFamily(name.split('/')[0])
  const compact = modelKey(name)
  if (/^claude|^(opus|sonnet|haiku|fable|mythos)-/.test(compact)) return 'anthropic'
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

/** 只连自家的工具 */
const SOURCE_FAMILY = { agy: 'google', kimi: 'moonshot', minimax: 'minimax' }

/**
 * 一条记录的渠道。
 * @param {{source: string, provider?: string, model?: string}} record
 * @returns {{source: string, provider: string, raw: string, inferred: boolean}}
 *   provider 为家族；raw 为记录里的原始标识（没有为 ''）；inferred 表示供应商是推断的
 */
function channelOf(record) {
  const source = lower(record?.source) || 'unknown'
  const raw = lower(record?.provider)
  if (raw) return { source, provider: providerFamily(raw), raw, inferred: false }
  const fixed = SOURCE_FAMILY[source]
  if (fixed) return { source, provider: fixed, raw: '', inferred: false }
  // Codex 旧缓存没有 provider：GPT 系按 openai 算（3.0.0 前 Codex 卡就是这么算的）
  return { source, provider: familyFromModel(record?.model) || 'unknown', raw: '', inferred: true }
}

/** @param {object} rule @returns {number} 规则具体程度；手动指定最高 */
const specificity = (rule) =>
  rule?.pinned ? 10 : ['source', 'provider', 'modelPrefix'].filter((k) => typeof rule?.[k] === 'string' && rule[k]).length

/** @param {object} rule @param {object} channel @returns {boolean} 供应商这一项对不对得上 */
function providerMatches(rule, channel) {
  if (!rule.provider) return true
  const want = lower(rule.provider)
  // 手动指定只认那一条渠道本身：有原始标识比原始标识，没有（旧记录）比推断出的家族，不按家族扩到别的渠道（Astra 第 2 轮 1-8）
  if (rule.pinned) return channel.raw ? channel.raw === want : channel.provider === want
  // 写家族名：按家族；写具体标识：只认这个标识（1-6）
  return FAMILIES.has(want) ? channel.provider === want : channel.raw === want || (!channel.raw && channel.provider === want)
}

/**
 * @param {object} rule @param {object} channel @param {string} key 归一后的模型名
 * @returns {boolean}
 */
function ruleMatches(rule, channel, key) {
  if (!rule || !['source', 'provider', 'modelPrefix'].some((k) => rule[k])) return false
  if (rule.source && lower(rule.source) !== channel.source) return false
  if (!providerMatches(rule, channel)) return false
  if (rule.modelPrefix && !key.startsWith(modelKey(rule.modelPrefix))) return false
  // 分不清的来源：规则没点名来源就不算命中
  if (!rule.source && (EXPLICIT_ONLY_SOURCES.has(channel.source) || (channel.inferred && NEEDS_PROVIDER_SOURCES.has(channel.source)))) return false
  return true
}

/**
 * 记录的渠道和按量付费里某一项是否精确匹配：同 pinned 的规则——有原始标识比原始标识，没有比家族。
 * @param {{source: string, provider?: string}} entry @param {object} channel @returns {boolean}
 */
function paygMatches(entry, channel) {
  if (!entry || lower(entry.source) !== channel.source) return false
  const want = lower(entry.provider)
  if (!want) return true
  return channel.raw ? channel.raw === want : channel.provider === want
}

/**
 * 一条记录归到哪。
 * - reason：命中套餐无；未归套餐 no-plan；待确认分 explicit-only / needs-provider / tie；按量付费 payg。
 * @param {object} record 带 source 的用量记录
 * @param {Array<{id: string, routes: Array<object>}>} plans 按界面顺序
 * @param {Array<{source: string, provider?: string}>} [payg] 按量付费渠道（不进任何套餐）
 * @returns {{planId: string|null, status: 'plan'|'unassigned'|'ambiguous'|'payg', channel: object, reason?: string}}
 */
function routeRecord(record, plans, payg) {
  const channel = channelOf(record)
  if (Array.isArray(payg) && payg.some((entry) => paygMatches(entry, channel)))
    return { planId: null, status: 'payg', channel, reason: 'payg' }
  const key = modelKey(record?.model)
  let best = 0
  let winners = []
  for (const plan of plans || []) {
    let score = 0
    for (const rule of plan.routes || []) if (ruleMatches(rule, channel, key)) score = Math.max(score, specificity(rule))
    if (score > best) {
      best = score
      winners = [plan.id]
    } else if (score && score === best) winners.push(plan.id)
  }
  if (winners.length === 1) return { planId: winners[0], status: 'plan', channel }
  if (winners.length > 1) return { planId: null, status: 'ambiguous', channel, reason: 'tie' }
  // 分不清的：没人点名就进待确认，不计入按量合计（1-5）
  if (EXPLICIT_ONLY_SOURCES.has(channel.source) && channel.provider !== 'anthropic')
    return { planId: null, status: 'ambiguous', channel, reason: 'explicit-only' }
  if (channel.inferred && NEEDS_PROVIDER_SOURCES.has(channel.source))
    return { planId: null, status: 'ambiguous', channel, reason: 'needs-provider' }
  return { planId: null, status: 'unassigned', channel, reason: 'no-plan' }
}

/** @param {object} channel @returns {string} 渠道键：来源:供应商（有原始标识用原始标识） */
const channelKey = (channel) => `${channel.source}:${channel.raw || channel.provider}`

/**
 * @param {Array<object>} records
 * @param {Array<{id: string, routes: Array<object>}>} plans
 * @param {Array<{source: string, provider?: string}>} [payg]
 * @returns {{byPlan: Map<string, Array<object>>, unassigned: Array<object>, ambiguous: Array<object>}}
 */
function routeRecords(records, plans, payg) {
  const byPlan = new Map((plans || []).map((plan) => [plan.id, []]))
  const unassigned = []
  const ambiguous = []
  for (const record of records || []) {
    const routed = routeRecord(record, plans, payg)
    const tagged = {
      ...record,
      channel: channelKey(routed.channel),
      ...(routed.reason ? { reason: routed.reason } : {}),
    }
    if (routed.status === 'plan') byPlan.get(routed.planId).push(tagged)
    else if (routed.status === 'ambiguous') ambiguous.push(tagged)
    else unassigned.push(tagged)
  }
  return { byPlan, unassigned, ambiguous }
}

/**
 * 一个套餐的规则可能用到哪些来源（判断某来源失败/旧账时会不会影响这张卡）。
 * @param {{routes: Array<object>}} plan @param {string[]} allSources @returns {string[]}
 */
function sourcesOfPlan(plan, allSources) {
  const set = new Set()
  for (const rule of plan?.routes || []) {
    if (!['source', 'provider', 'modelPrefix'].some((k) => rule?.[k])) continue
    if (rule.source) set.add(lower(rule.source))
    else for (const id of allSources) if (!EXPLICIT_ONLY_SOURCES.has(id)) set.add(id)
  }
  return [...set]
}

module.exports = { providerFamily, familyFromModel, channelOf, channelKey, modelKey, routeRecord, routeRecords, sourcesOfPlan, EXPLICIT_ONLY_SOURCES, FAMILIES }
