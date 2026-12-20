/**
 * 渠道（工具 + 供应商）的显示名，订阅卡和「未归套餐」卡共用。
 * @module pages/plan/channels
 */

/** 来源 id → 工具名 */
export const SOURCE_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  zcode: 'ZCode',
  kimi: 'Kimi Code',
  minimax: 'MiniMax Code',
  dsh: 'DeepSeek Harness',
  codepal: 'CodePal 后台调用',
}

/** 供应商家族 → 显示名 */
export const PROVIDER_LABELS = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  zhipu: '智谱',
  moonshot: 'Kimi',
  minimax: 'MiniMax',
  bailian: '阿里云百炼',
  volcengine: '火山方舟',
  baiduqianfan: '百度千帆',
  deepseek: 'DeepSeek',
  unknown: '未知供应商',
}

/** @param {string} id @returns {string} */
export const sourceLabel = (id) => SOURCE_LABELS[id] || id || '任意工具'
/** @param {string} id @returns {string} */
export const providerLabel = (id) => PROVIDER_LABELS[id] || id || '任意供应商'

/**
 * @param {{source?: string, provider?: string, modelPrefix?: string}} route
 * @returns {string} 例：「Claude Code · Anthropic」「任意工具 · 智谱」
 */
export function routeLabel(route) {
  const parts = [route?.source ? sourceLabel(route.source) : '任意工具', route?.provider ? providerLabel(route.provider) : '任意供应商']
  if (route?.modelPrefix) parts.push(`${route.modelPrefix}…`)
  if (route?.pinned) parts.push('指定')
  return parts.join(' · ')
}

/** 工具 id → keyHints 里的 harness（两边一致，留一层以防以后不同） */
const HARNESS_OF_SOURCE = { claude: 'claude', codex: 'codex', zcode: 'zcode', kimi: 'kimi', minimax: 'minimax' }

/**
 * 一条规则对应的当前 key 尾号（只作提示）。规则没写工具时列出所有同供应商的尾号。
 * @param {object} route @param {Array<{harness: string, provider: string, tail: string}>} hints @param {(p: string) => string} family
 * @returns {string[]} 去重后的尾号
 */
export function tailsForRoute(route, hints, family) {
  const out = new Set()
  for (const hint of hints || []) {
    if (route?.source && HARNESS_OF_SOURCE[route.source] !== hint.harness) continue
    if (route?.provider && family(hint.provider) !== family(route.provider)) continue
    out.add(hint.tail)
  }
  return [...out]
}

/**
 * 前端用的供应商家族归一（和主进程 planRouting.providerFamily 同一套关键词，只用于显示尾号）。
 * @param {string} provider @returns {string}
 */
export function familyOf(provider) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : ''
  if (!id) return ''
  const table = [
    ['baiduqianfan', ['baiduqianfan', 'qianfan', 'baidubce', 'baidu']],
    ['zhipu', ['zhipu', 'bigmodel', 'zai', 'glm']],
    ['moonshot', ['moonshot', 'kimi']],
    ['minimax', ['minimax', 'minimaxi']],
    ['bailian', ['bailian', 'dashscope', 'aliyun', 'qwen']],
    ['volcengine', ['volcengine', 'volces', 'ark', 'doubao']],
    ['deepseek', ['deepseek']],
    ['google', ['google', 'gemini']],
    ['anthropic', ['anthropic', 'claude']],
    ['openai', ['openai', 'chatgpt']],
  ]
  const tokens = id.split(/[^a-z0-9]+/).filter(Boolean)
  for (const [family, words] of table) if (words.some((w) => id === w || tokens.includes(w) || (w.length >= 5 && id.includes(w)))) return family
  return id
}
