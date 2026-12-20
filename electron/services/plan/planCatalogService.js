/**
 * 套餐清单：有哪些套餐、叫什么、用什么币种、按哪些渠道归用量（3.0.0 计划第 5 节）。
 * - 周期、价格、续费这些账本数据仍在 planLedgerV1 里，按套餐 id 存；这里只管清单。
 * - 清单没存过时就是升级前的两张卡（claude、codex），id 不变，旧账本原样接上。
 * - 模板只给名字、币种和默认渠道；价格不预填（各家价格常变，拿不到官方价不编），用户在卡片里填。
 * @module services/plan/planCatalogService
 */
const { randomUUID } = require('node:crypto')

const CATALOG_KEY = 'planCatalogV1'
const MAX_PLANS = 24
const MAX_ROUTES = 12
const MAX_PAYG = 64
// 归档：有账本周期的永远留着（加回来才接得上），没周期的只留最近 24 张
const MAX_ARCHIVED = 200

/** 套餐模板：id → 默认名、币种、默认渠道 */
const TEMPLATES = Object.freeze({
  claude: { name: 'Claude Code', region: 'global', currency: 'USD', routes: [{ source: 'claude', provider: 'anthropic' }] },
  codex: { name: 'Codex', region: 'global', currency: 'USD', routes: [{ source: 'codex', provider: 'openai' }] },
  google: { name: 'Google AI（agy）', region: 'global', currency: 'USD', routes: [{ source: 'agy' }] },
  zhipu: { name: '智谱 GLM Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'zhipu' }] },
  kimi: { name: 'Kimi Code 会员', region: 'cn', currency: 'CNY', routes: [{ provider: 'moonshot' }] },
  minimax: { name: 'MiniMax Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'minimax' }] },
  bailian: { name: '阿里云百炼 Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'bailian' }] },
  volcengine: { name: '火山方舟 Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'volcengine' }] },
  qianfan: { name: '百度千帆 Coding Plan', region: 'cn', currency: 'CNY', routes: [{ provider: 'baiduqianfan' }] },
  deepseek: { name: 'DeepSeek', region: 'cn', currency: 'CNY', routes: [{ provider: 'deepseek' }] },
  custom: { name: '自定义套餐', region: 'custom', currency: 'USD', routes: [] },
})

const SOURCE_IDS = ['claude', 'codex', 'dsh', 'codepal', 'agy', 'zcode', 'kimi', 'minimax']

/** @param {string} id @returns {boolean} 套餐 id 是否合法（升级前两张卡 + 新建的 p- 开头） */
const validPlanIdShape = (id) => id === 'claude' || id === 'codex' || (typeof id === 'string' && /^p-[a-z0-9]{8,32}$/.test(id))

/** @param {unknown} text @param {number} max @returns {string} 去空白并截断的短文本 */
const shortText = (text, max) => (typeof text === 'string' ? text.trim().slice(0, max) : '')

/**
 * 渠道标识（provider / modelPrefix）：先去首尾空白，再按完整长度（≤64）和字符集校验，不合法整次拒绝（不截断后再用）。
 * @param {unknown} text @returns {string|null}
 */
const cleanIdentifier = (text) => {
  if (typeof text !== 'string') return null
  const trimmed = text.trim().toLowerCase()
  if (!trimmed || trimmed.length > 64 || !/^[a-z0-9._/-]+$/.test(trimmed)) return null
  return trimmed
}

/**
 * @param {unknown} route
 * @returns {object|null} 合法规则（只留认识的字段），否则 null
 */
function cleanRoute(route) {
  if (!route || typeof route !== 'object' || Array.isArray(route)) return null
  const out = {}
  // 用户在「未归套餐」里手动归到这张卡的渠道，优先于自动规则
  if (route.pinned !== undefined) {
    if (typeof route.pinned !== 'boolean') return null
    if (route.pinned) out.pinned = true
  }
  if (route.source !== undefined) {
    if (!SOURCE_IDS.includes(route.source)) return null
    out.source = route.source
  }
  for (const key of ['provider', 'modelPrefix']) {
    if (route[key] === undefined) continue
    const value = cleanIdentifier(route[key])
    if (!value) return null
    out[key] = value
  }
  return out.source || out.provider || out.modelPrefix ? out : null
}

/**
 * 按量付费渠道：只要来源，可选供应商（具体标识或家族）。
 * @param {unknown} entry
 * @returns {{source: string, provider?: string}|null}
 */
function cleanPayg(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  if (!SOURCE_IDS.includes(entry.source)) return null
  const out = { source: entry.source }
  if (entry.provider !== undefined) {
    const provider = cleanIdentifier(entry.provider)
    if (!provider) return null
    out.provider = provider
  }
  return out
}

/** @returns {object} 升级前的默认清单 */
function defaultCatalog() {
  return {
    schemaVersion: 1,
    plans: ['claude', 'codex'].map((id) => ({ id, templateId: id, name: TEMPLATES[id].name, currency: TEMPLATES[id].currency, routes: structuredClone(TEMPLATES[id].routes) })),
  }
}

/** @param {unknown} stored @returns {object} 校验过的清单；坏了抛 INVALID_CATALOG */
function checkCatalog(stored) {
  if (!stored || stored.schemaVersion !== 1 || !Array.isArray(stored.plans) || stored.plans.length > MAX_PLANS) throw Error('INVALID_CATALOG')
  const ids = new Set()
  for (const plan of stored.plans) {
    if (!plan || !validPlanIdShape(plan.id) || ids.has(plan.id) || !TEMPLATES[plan.templateId] || !shortText(plan.name, 40) ||
      !['USD', 'CNY'].includes(plan.currency) || !Array.isArray(plan.routes) || plan.routes.length > MAX_ROUTES ||
      plan.routes.some((route) => !cleanRoute(route))) throw Error('INVALID_CATALOG')
    ids.add(plan.id)
  }
  // 移走的套餐留个底（id、名字、币种、渠道），从同一模板加回来时接上原账本
  if (stored.archived !== undefined) {
    if (!Array.isArray(stored.archived) || stored.archived.length > MAX_ARCHIVED) throw Error('INVALID_CATALOG')
    for (const plan of stored.archived) {
      if (!plan || !validPlanIdShape(plan.id) || ids.has(plan.id) || !TEMPLATES[plan.templateId] || !['USD', 'CNY'].includes(plan.currency) ||
        !Array.isArray(plan.routes) || plan.routes.some((route) => !cleanRoute(route))) throw Error('INVALID_CATALOG')
      ids.add(plan.id)
    }
  }
  // 按量付费渠道（旧清单没有这个字段照常读）
  if (stored.payg !== undefined) {
    if (!Array.isArray(stored.payg) || stored.payg.length > MAX_PAYG) throw Error('INVALID_CATALOG')
    for (const entry of stored.payg) if (!cleanPayg(entry)) throw Error('INVALID_CATALOG')
  }
  return stored
}

/**
 * @param {{store: object, idFn?: Function, hasCyclesFn?: (id: string) => boolean}} deps
 *   electron-store、可注入的 id 生成、某套餐账本里有没有周期（有就不许改币种）
 * @returns {object} 清单服务
 */
function createPlanCatalogService({ store, idFn = () => 'p-' + randomUUID().replace(/-/g, '').slice(0, 16), hasCyclesFn = () => false }) {
  let queue = Promise.resolve()
  const serialize = (fn) => {
    const result = queue.then(fn)
    queue = result.catch(() => {})
    return result
  }
  const load = () => {
    const stored = store.get(CATALOG_KEY)
    return stored === undefined ? defaultCatalog() : checkCatalog(structuredClone(stored))
  }
  const save = async (catalog) => {
    checkCatalog(catalog)
    await store.set(CATALOG_KEY, catalog)
    return structuredClone(catalog)
  }
  return {
    /** @returns {object} 当前清单（同步读，供路由和校验用） */
    list: () => structuredClone(load()),
    /** @param {string} id @returns {boolean} */
    has: (id) => load().plans.some((plan) => plan.id === id),
    /** @returns {Array<object>} 模板列表（界面「添加套餐」用） */
    templates: () => Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.name, region: t.region, currency: t.currency, routes: structuredClone(t.routes) })),
    /** @param {{templateId: string, name?: string, currency?: string}} input @returns {Promise<object>} */
    add: (input) => serialize(async () => {
      const catalog = load()
      const template = TEMPLATES[input?.templateId]
      if (!template) throw Error('INVALID_TEMPLATE')
      if (catalog.plans.length >= MAX_PLANS) throw Error('TOO_MANY_PLANS')
      const currency = input.currency === undefined ? template.currency : input.currency
      if (!['USD', 'CNY'].includes(currency)) throw Error('INVALID_CURRENCY')
      // 同一模板之前移走过：接回最近移走的那张（原 id、名字、币种、渠道），旧账本接得上（Astra 1-2）
      const archived = catalog.archived || []
      const index = archived.map((p) => p.templateId).lastIndexOf(input.templateId)
      if (index >= 0 && input.currency === undefined && input.name === undefined) {
        const [restored] = archived.splice(index, 1)
        catalog.archived = archived
        catalog.plans.push(restored)
        return save(catalog)
      }
      // 升级前两张卡删掉后再加回来，用回原 id
      const legacyId = (input.templateId === 'claude' || input.templateId === 'codex') && !catalog.plans.some((p) => p.id === input.templateId) && !archived.some((p) => p.id === input.templateId) ? input.templateId : null
      const plan = { id: legacyId || idFn(), templateId: input.templateId, name: shortText(input.name, 40) || template.name, currency, routes: structuredClone(template.routes) }
      if (catalog.plans.some((p) => p.id === plan.id)) throw Error('INVALID_PLAN')
      catalog.plans.push(plan)
      return save(catalog)
    }),
    /** @param {string} id @returns {Promise<object>} 从清单移走；账本数据保留，加回同 id 时还在 */
    remove: (id) => serialize(async () => {
      const catalog = load()
      const removed = catalog.plans.find((plan) => plan.id === id)
      if (!removed) throw Error('INVALID_PLAN')
      // 有周期的留底不丢；没周期的超过 24 张丢最早的；总数到顶再丢最早的（Astra 第 2 轮 1-2）
      let archived = [...(catalog.archived || []), removed]
      const empty = archived.filter((p) => !hasCyclesFn(p.id))
      const drop = new Set(empty.slice(0, Math.max(0, empty.length - MAX_PLANS)).map((p) => p.id))
      archived = archived.filter((p) => !drop.has(p.id)).slice(-MAX_ARCHIVED)
      return save({ ...catalog, plans: catalog.plans.filter((plan) => plan.id !== id), archived })
    }),
    /** @param {string} id @param {{name?: string, currency?: string, routes?: Array<object>}} patch @returns {Promise<object>} */
    update: (id, patch) => serialize(async () => {
      const catalog = load()
      const plan = catalog.plans.find((p) => p.id === id)
      if (!plan) throw Error('INVALID_PLAN')
      if (patch?.name !== undefined) {
        const name = shortText(patch.name, 40)
        if (!name) throw Error('INVALID_NAME')
        plan.name = name
      }
      if (patch?.currency !== undefined && patch.currency !== plan.currency) {
        if (!['USD', 'CNY'].includes(patch.currency)) throw Error('INVALID_CURRENCY')
        // 已经填过订阅费的套餐不许改币种：周期价格只是数字，改了币种历史就全按新币种读错了（Astra 1-10）
        if (hasCyclesFn(id)) throw Error('CURRENCY_LOCKED')
        plan.currency = patch.currency
      }
      if (patch?.routes !== undefined) {
        if (!Array.isArray(patch.routes) || patch.routes.length > MAX_ROUTES) throw Error('INVALID_ROUTES')
        const routes = patch.routes.map(cleanRoute)
        if (routes.some((route) => !route)) throw Error('INVALID_ROUTES')
        plan.routes = routes
      }
      return save(catalog)
    }),
    /**
     * 「未归套餐」里把一条渠道手动归到某张卡：别的卡上同一渠道的手动指定一并去掉，保证只归这一张（Astra 1-8）。
     * @param {string} id @param {{source: string, provider?: string}} route @returns {Promise<object>}
     */
    assign: (id, route) => serialize(async () => {
      const catalog = load()
      const target = catalog.plans.find((p) => p.id === id)
      const clean = cleanRoute({ source: route?.source, ...(route?.provider ? { provider: route.provider } : {}), pinned: true })
      if (!target || !clean || !clean.source) throw Error('INVALID_ROUTES')
      const same = (r) => r.pinned && r.source === clean.source && (r.provider || '') === (clean.provider || '') && !r.modelPrefix
      // 在用的卡和归档卡一起清：恢复归档卡时不会带回过期的手动指定（第 1 轮 1-5）
      for (const plan of [...catalog.plans, ...(Array.isArray(catalog.archived) ? catalog.archived : [])])
        plan.routes = plan.routes.filter((r) => !same(r))
      if (target.routes.length >= MAX_ROUTES) throw Error('INVALID_ROUTES')
      target.routes.push(clean)
      // 归到某订阅时自动从按量付费里去掉同一来源
      if (Array.isArray(catalog.payg)) catalog.payg = catalog.payg.filter((entry) => entry.source !== clean.source)
      return save(catalog)
    }),
    /**
     * 「归到… → 按量付费」：加到 payg 并去掉所有卡同一来源的手动指定；取消时移除。
     * @param {string} source @param {string|undefined} provider @param {boolean} payg @returns {Promise<object>}
     */
    setPayg: (source, provider, payg) => serialize(async () => {
      const catalog = load()
      const clean = cleanPayg(provider === undefined ? { source } : { source, provider })
      if (!clean || typeof payg !== 'boolean') throw Error('INVALID_ROUTES')
      const current = Array.isArray(catalog.payg) ? catalog.payg : []
      let next
      if (payg) {
        const exists = current.some((entry) => entry.source === clean.source && (entry.provider || '') === (clean.provider || ''))
        next = exists ? current : [...current, clean]
        for (const plan of [...catalog.plans, ...(Array.isArray(catalog.archived) ? catalog.archived : [])])
          plan.routes = plan.routes.filter((r) => !(r.pinned && r.source === clean.source && !r.modelPrefix))
      } else {
        next = current.filter((entry) => {
          if (entry.source !== clean.source) return true
          return Boolean(clean.provider) && Boolean(entry.provider) && entry.provider !== clean.provider
        })
      }
      if (catalog.payg !== undefined || next.length) catalog.payg = next
      return save(catalog)
    }),
  }
}

module.exports = { CATALOG_KEY, TEMPLATES, SOURCE_IDS, validPlanIdShape, cleanRoute, cleanPayg, defaultCatalog, createPlanCatalogService }
