/**
 * 定价注册表 spec
 *
 * 负责：
 * - 声明 pricing 配置的 schema 校验规则
 * - 提供硬编码 fallback（极端情况下的最终兜底）
 * - 通过 remoteConfigLoader 被加载、拉取、缓存
 *
 * 数据结构：
 * - version / updatedAt 元信息
 * - exchangeRate: 美元对人民币汇率（用于费用计算的汇率换算）
 * - aliases: Object<normalizedAliasKey, canonicalId>
 *   - 同一上游模型在不同客户端 / 版本里写成不同 id（如 DSH 的 deepseek-flash 与
 *     老日志的 deepseek-v4-flash）时，用这张表归一到 canonical，避免裂成多行 / 显示 --
 * - models: Object<modelKey, pricingEntry>
 *   - pricingEntry: { displayName, input, output, cacheRead, cacheWrite }
 *   - 单价单位：美元 / 百万 token
 *
 * @module electron/services/registries/pricingRegistry
 */

const { loadPackagedJson } = require('./loadPackagedJson')

// 硬编码兜底：src/config/pricing.json 的一份副本（模型、别名、汇率都一样）
// 打包的 pricing.json 和缓存都读不到时用它，应用仍能给每个已知模型算费用
const HARDCODED_PRICING_FALLBACK = Object.freeze({
  version: 'hardcoded-fallback',
  updatedAt: null,
  exchangeRate: 6.7017,
  // 别名 → canonical：同一上游模型在不同客户端 / 版本里写成不同 id 时归一
  // （keys 与 canonical 都写成 normalizeModelKey 之后的形式）
  aliases: {
    'gpt-6-astra-for-law': 'gpt-6-astra-law',
    'deepseek-v4-flash': 'deepseek-v4.1-flash',
    'deepseek-flash': 'deepseek-v4.1-flash',
    'deepseek-v4-1-flash-expires-on-0910': 'deepseek-v4.1-flash',
    'k3-256k': 'kimi-k3',
    'deepseek-v4-1-flash-1017': 'deepseek-v4.1-flash',
    'deepseek-v4-1-flash-1214': 'deepseek-v4.1-flash',
    'glm-x-preview-k': 'glm-5-4',
  },
  // 和 src/config/pricing.json 的 models 逐项一致（含 history 历史价），顺序也一样。
  // tests/plan/pricingFallbackSync.test.js 守着：改了 pricing.json 就把同样的改动抄到这里。
  models: {
    'claude-opus-5-6': {"displayName": "Claude Opus 5.6", "input": 4, "output": 20, "cacheRead": 0.2, "cacheWrite": 5},
    'claude-sonnet-5-6': {"displayName": "Claude Sonnet 5.6", "input": 2, "output": 10, "cacheRead": 0.1, "cacheWrite": 2.5},
    'gpt-6-1-terra': { displayName: 'GPT-6.1 Terra', input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
    'claude-fable-5-2': { displayName: 'Claude Fable 5.2', input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    'claude-mythos-5-2': { displayName: 'Claude Mythos 5.2', input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    'claude-haiku-5-5': { displayName: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    'gpt-6-cyber': { displayName: 'GPT-6 Cyber', input: 20, output: 100, cacheRead: 2, cacheWrite: 25 },
    'gpt-6-rosalind': { displayName: 'GPT-6 Rosalind', input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
    'gpt-6-astra-law': { displayName: 'GPT-6 Astra for Law', input: 10, output: 50, cacheRead: 1, cacheWrite: 0 },
    'gpt-6-1-sol': { displayName: 'GPT-6.1 Sol', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, history: [{ until: '2026-10-07', input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }] },
    'claude-opus-5-5': { displayName: 'Claude Opus 5.5', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    'claude-opus-5': { displayName: 'Claude Opus 5', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    'gpt-6-astra': { displayName: 'GPT-6 Astra', input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
    'gpt-6-sol': { displayName: 'GPT-6 Sol', input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
    'gpt-6-luna': { displayName: 'GPT-6 Luna', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    'claude-fable-5-1': { displayName: 'Claude Fable 5.1', input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
    'claude-opus-4-8': { displayName: 'Claude Opus 4.8', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    'claude-opus-4-7': { displayName: 'Claude Opus 4.7', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    'claude-opus-4-6': { displayName: 'Claude Opus 4.6', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    'claude-sonnet-4-6': { displayName: 'Claude Sonnet 4.6', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    'claude-sonnet-5': { displayName: 'Claude Sonnet 5', input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
    'claude-haiku-4-5': { displayName: 'Claude Haiku 4.5', input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    'claude-haiku-4-5-20251001': { displayName: 'Claude Haiku 4.5', input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    'gpt-5-5': { displayName: 'GPT-5.5', input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0 },
    'gpt-5-6': { displayName: 'GPT-5.6 Sol', input: 5, output: 30, cacheRead: 0.5, cacheWrite: 6.25 },
    'gpt-5-6-sol': { displayName: 'GPT-5.6 Sol', input: 5, output: 30, cacheRead: 0.5, cacheWrite: 6.25 },
    'gpt-5-6-terra': { displayName: 'GPT-5.6 Terra', input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5, history: [{ until: '2026-07-30', input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 3.125 }] },
    'gpt-5-6-luna': { displayName: 'GPT-5.6 Luna', input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, history: [{ until: '2026-07-30', input: 1, output: 6, cacheRead: 0.1, cacheWrite: 1.25 }] },
    'gpt-5': { displayName: 'GPT-5', input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
    'gpt-5-codex': { displayName: 'GPT-5-Codex', input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
    'gpt-5-mini': { displayName: 'GPT-5 mini', input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 },
    'gpt-5-2': { displayName: 'GPT-5.2', input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
    'gpt-5-2-codex': { displayName: 'GPT-5.2-Codex', input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
    'gpt-5-3-codex': { displayName: 'GPT-5.3 Codex', input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
    'gpt-5-4': { displayName: 'GPT-5.4', input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 0 },
    'gpt-5-4-mini': { displayName: 'GPT-5.4 mini', input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0 },
    'kimi-k3': { displayName: 'Kimi K3', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
    'kimi-k2-5': { displayName: 'Kimi K2.5', input: 0.6, output: 3, cacheRead: 0.15, cacheWrite: 0 },
    'kimi-for-coding': { displayName: 'Kimi for Coding', input: 0.6, output: 3, cacheRead: 0.15, cacheWrite: 0 },
    'deepseek-v4-1-flash': {"displayName": "DeepSeek V4.1 Flash", "input": 0.149216, "output": 0.596863, "cacheRead": 0.002984, "cacheWrite": 0.149216, "history": [{"until": "2026-12-20", "input": 0.148692, "output": 0.594769, "cacheRead": 0.002974, "cacheWrite": 0.148692}, {"until": "2026-12-21", "input": 0.14912, "output": 0.596481, "cacheRead": 0.002982, "cacheWrite": 0.14912}, {"until": "2026-12-28", "input": 0.149069, "output": 0.596276, "cacheRead": 0.002981, "cacheWrite": 0.149069}]},
    'deepseek-v4-flash-vision-exp': {"displayName": "DeepSeek V4 Flash (Vision)", "input": 0.149216, "output": 0.596863, "cacheRead": 0.002984, "cacheWrite": 0.149216, "history": [{"until": "2026-12-20", "input": 0.148692, "output": 0.594769, "cacheRead": 0.002974, "cacheWrite": 0.148692}, {"until": "2026-12-21", "input": 0.14912, "output": 0.596481, "cacheRead": 0.002982, "cacheWrite": 0.14912}, {"until": "2026-12-28", "input": 0.149069, "output": 0.596276, "cacheRead": 0.002981, "cacheWrite": 0.149069}]},
    'deepseek-v4-pro': {"displayName": "DeepSeek V4 Pro", "input": 0.671471, "output": 2.014414, "cacheRead": 0.022382, "cacheWrite": 0.671471, "history": [{"until": "2026-12-20", "input": 0.669115, "output": 2.007345, "cacheRead": 0.022304, "cacheWrite": 0.669115}, {"until": "2026-12-21", "input": 0.671041, "output": 2.013123, "cacheRead": 0.022368, "cacheWrite": 0.671041}, {"until": "2026-12-28", "input": 0.670811, "output": 2.012432, "cacheRead": 0.02236, "cacheWrite": 0.670811}]},
    'glm-5-3': {"displayName": "GLM-5.3", "input": 1.193727, "output": 4.178044, "cacheRead": 0.298432, "cacheWrite": 1.193727, "history": [{"until": "2026-12-20", "input": 1.189538, "output": 4.163383, "cacheRead": 0.297385, "cacheWrite": 1.189538}, {"until": "2026-12-21", "input": 1.192962, "output": 4.175365, "cacheRead": 0.29824, "cacheWrite": 1.192962}, {"until": "2026-12-28", "input": 1.192553, "output": 4.173934, "cacheRead": 0.298138, "cacheWrite": 1.192553}]},
    'glm-5-3-flash': {"displayName": "GLM-5.3-Flash", "input": 0.119373, "output": 0.417804, "cacheRead": 0.03432, "cacheWrite": 0.119373, "history": [{"until": "2026-12-21", "input": 0.119296, "output": 0.417537, "cacheRead": 0.034298, "cacheWrite": 0.119296}, {"until": "2026-12-28", "input": 0.119255, "output": 0.417393, "cacheRead": 0.034286, "cacheWrite": 0.119255}]},
    'glm-5-4': {"displayName": "GLM-5.4", "input": 1.193727, "output": 4.178044, "cacheRead": 0.298432, "cacheWrite": 1.193727, "history": [{"until": "2026-12-21", "input": 1.192962, "output": 4.175365, "cacheRead": 0.29824, "cacheWrite": 1.192962}, {"until": "2026-12-28", "input": 1.192553, "output": 4.173934, "cacheRead": 0.298138, "cacheWrite": 1.192553}]},
    'claude-fable-5': { displayName: 'Claude Fable 5', input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
    'claude-mythos-5-1': { displayName: 'Claude Mythos 5.1', input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
    'claude-mythos-5': { displayName: 'Claude Mythos 5', input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
    'claude-opus-4-5': { displayName: 'Claude Opus 4.5', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    'claude-sonnet-4-5': { displayName: 'Claude Sonnet 4.5', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    'gpt-5-1': { displayName: 'GPT-5.1', input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
    'gpt-5-4-nano': { displayName: 'GPT-5.4 nano', input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite: 0 },
    'gpt-5-nano': { displayName: 'GPT-5 nano', input: 0.05, output: 0.4, cacheRead: 0.005, cacheWrite: 0 },
    'gpt-5-5-pro': { displayName: 'GPT-5.5 pro', input: 30, output: 180, cacheRead: 30, cacheWrite: 0 },
    'gpt-5-4-pro': { displayName: 'GPT-5.4 pro', input: 30, output: 180, cacheRead: 30, cacheWrite: 0 },
    'gpt-5-2-pro': { displayName: 'GPT-5.2 pro', input: 21, output: 168, cacheRead: 21, cacheWrite: 0 },
    'gpt-5-pro': { displayName: 'GPT-5 pro', input: 15, output: 120, cacheRead: 15, cacheWrite: 0 },
    'gemini-4-neon': { displayName: 'Gemini 4 Neon', input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
    'gemini-4-carbon': { displayName: 'Gemini 4 Carbon', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
    'gemini-4-hydrogen': { displayName: 'Gemini 4 Hydrogen', input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
    'gemini-helium': { displayName: 'Gemini Helium', input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
    'gpt-6-3-astra': { displayName: 'GPT-6.3 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    'gpt-6-2-sol': { displayName: 'GPT-6.2 Sol', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    'gpt-6-2-astra': { displayName: 'GPT-6.2 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    'codex-auto-review': { displayName: 'Codex Auto-review', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
})

/**
 * 校验 pricing 数据结构
 * @param {unknown} data - 待校验对象
 * @returns {{ valid: true } | { valid: false, error: string }}
 */
function validatePricing(data) {
  if (!data || typeof data !== 'object') {
    return { valid: false, error: 'pricing 必须是对象' }
  }

  if (typeof data.exchangeRate !== 'number' || data.exchangeRate <= 0) {
    return { valid: false, error: 'exchangeRate 必须是正数' }
  }

  if (!data.models || typeof data.models !== 'object' || Array.isArray(data.models)) {
    return { valid: false, error: 'models 必须是对象' }
  }

  const modelKeys = Object.keys(data.models)
  if (modelKeys.length === 0) {
    return { valid: false, error: 'models 不能为空' }
  }

  // aliases 可选：存在则必须是 string → string 的映射（指向不存在的 canonical 只会在查表时落空，不阻断加载）
  if (data.aliases !== undefined) {
    if (!data.aliases || typeof data.aliases !== 'object' || Array.isArray(data.aliases)) {
      return { valid: false, error: 'aliases 必须是对象' }
    }
    for (const [alias, target] of Object.entries(data.aliases)) {
      if (typeof target !== 'string' || !target.trim()) {
        return { valid: false, error: `aliases.${alias} 必须是非空字符串` }
      }
    }
  }

  for (const key of modelKeys) {
    const entry = data.models[key]
    if (!entry || typeof entry !== 'object') {
      return { valid: false, error: `models.${key} 必须是对象` }
    }
    // displayName 可选，但存在必须是字符串
    if (entry.displayName !== undefined && typeof entry.displayName !== 'string') {
      return { valid: false, error: `models.${key}.displayName 必须是字符串` }
    }
    // 四个价格字段必须都是非负数
    for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      if (typeof entry[field] !== 'number' || entry[field] < 0) {
        return { valid: false, error: `models.${key}.${field} 必须是非负数` }
      }
    }
    // history 可选：旧价格段，按 until 严格递增；旧版本 app 不读这个字段，所以只加不改顶层
    if (entry.history !== undefined) {
      const error = validatePriceHistory(entry.history)
      if (error) return { valid: false, error: `models.${key}.history ${error}` }
    }
  }

  return { valid: true }
}

/**
 * 校验一个模型的历史价格段
 * @param {unknown} history - 待校验的 history 字段
 * @returns {string|null} 错误说明；合法返回 null
 */
function validatePriceHistory(history) {
  if (!Array.isArray(history)) return '必须是数组'
  let prior = ''
  for (const segment of history) {
    const until = segment?.until
    const validDay = typeof until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(until)
      && new Date(until + 'T00:00:00Z').toISOString().slice(0, 10) === until
    if (!validDay) return 'until 必须是合法日期'
    if (until <= prior) return 'until 必须严格递增'
    prior = until
    for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      if (typeof segment[field] !== 'number' || !Number.isFinite(segment[field]) || segment[field] < 0) return `${field} 必须是非负数`
    }
  }
  return null
}

/**
 * pricing 的 loader spec
 */
const pricingRegistrySpec = {
  name: 'pricing',
  remotePath: 'src/config/pricing.json',
  cacheFileName: 'pricing.cache.json',
  packaged: loadPackagedJson('src/config/pricing.json'),
  hardcoded: HARDCODED_PRICING_FALLBACK,
  validate: validatePricing,
}

/**
 * 取当前生效的别名表（打包 JSON 优先，缺失时用硬编码兜底）
 * 供主进程侧的展示数据装配做同一上游模型的归并
 * @returns {Record<string, string>}
 */
function getPricingAliases() {
  return (pricingRegistrySpec.packaged && pricingRegistrySpec.packaged.aliases)
    || HARDCODED_PRICING_FALLBACK.aliases
    || {}
}

/**
 * 取当前生效的定价条目表（打包 JSON 优先，缺失时用硬编码兜底）
 * @returns {Record<string, object>}
 */
function getPricingModels() {
  return (pricingRegistrySpec.packaged && pricingRegistrySpec.packaged.models)
    || HARDCODED_PRICING_FALLBACK.models
    || {}
}

module.exports = {
  pricingRegistrySpec,
  validatePricing,
  HARDCODED_PRICING_FALLBACK,
  getPricingAliases,
  getPricingModels,
}
