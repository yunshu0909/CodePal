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
 * @param {unknown} route
 * @returns {object|null} 合法规则（只留认识的字段），否则 null
 */
function cleanRoute(route) {
  if (!route || typeof route !== 'object' || Array.isArray(route)) return null
  const out = {}
  if (route.source !== undefined) {
    if (!SOURCE_IDS.includes(route.source)) return null
    out.source = route.source
  }
  for (const key of ['provider', 'modelPrefix']) {
    if (route[key] === undefined) continue
    const value = shortText(route[key], 64).toLowerCase()
    if (!value || !/^[a-z0-9._/-]+$/.test(value)) return null
    out[key] = value
  }
  return Object.keys(out).length ? out : null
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
  return stored
}

/** @param {{store: object, idFn?: Function}} deps electron-store 与可注入的 id 生成 @returns {object} 清单服务 */
function createPlanCatalogService({ store, idFn = () => 'p-' + randomUUID().replace(/-/g, '').slice(0, 16) }) {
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
      // 升级前两张卡删掉后再加回来，用回原 id，旧账本接得上
      const legacyId = (input.templateId === 'claude' || input.templateId === 'codex') && !catalog.plans.some((p) => p.id === input.templateId) ? input.templateId : null
      const plan = { id: legacyId || idFn(), templateId: input.templateId, name: shortText(input.name, 40) || template.name, currency, routes: structuredClone(template.routes) }
      if (catalog.plans.some((p) => p.id === plan.id)) throw Error('INVALID_PLAN')
      catalog.plans.push(plan)
      return save(catalog)
    }),
    /** @param {string} id @returns {Promise<object>} 从清单移走；账本数据保留，加回同 id 时还在 */
    remove: (id) => serialize(async () => {
      const catalog = load()
      const next = catalog.plans.filter((plan) => plan.id !== id)
      if (next.length === catalog.plans.length) throw Error('INVALID_PLAN')
      return save({ ...catalog, plans: next })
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
      if (patch?.currency !== undefined) {
        if (!['USD', 'CNY'].includes(patch.currency)) throw Error('INVALID_CURRENCY')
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
  }
}

module.exports = { CATALOG_KEY, TEMPLATES, SOURCE_IDS, validPlanIdShape, cleanRoute, defaultCatalog, createPlanCatalogService }
