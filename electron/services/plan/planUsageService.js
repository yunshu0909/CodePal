/**
 * Source-aware subscription API equivalent costs.
 * - Normalize aliases before vendor eligibility and pricing.
 * - Freeze one merged effective pricing snapshot for every query.
 * - Price each record by its Beijing date; user-filled prices only fill models the catalog has no valid price for.
 * @module electron/services/plan/planUsageService
 */
const {
  pricingRegistrySpec
} = require('../registries/pricingRegistry');
const {
  getRemoteConfig
} = require('../remoteConfigLoader');

const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const validRates = entry => entry && RATE_FIELDS.every(field => typeof entry[field] === 'number' && Number.isFinite(entry[field]) && entry[field] >= 0);
const normalizeKey = name => String(name ?? '').toLowerCase().replace(/[\s.]+/g, '-');
// 别名表统一成「键已归一」的形状：过滤自填价和计费都查这一份，带点别名键也能命中
const normalizeAliases = (aliases) => {
  const out = {};
  if (!aliases || typeof aliases !== 'object') return out;
  for (const [alias, target] of Object.entries(aliases)) {
    if (typeof target !== 'string' || !target.trim()) continue;
    out[normalizeKey(alias)] = target.trim();
  }
  return out;
};
const beijingDay = timestamp => {
  const time = new Date(timestamp).getTime();
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : null;
};
/** @param {object} entry Catalog model entry. @param {string|null} day Beijing date. @returns {object} Rates effective on that date. */
function priceAt(entry, day) {
  // history 按 until 升序：第一个 day < until 的段就是当时价格；自填价不带 history，永远用顶层
  for (const segment of Array.isArray(entry.history) ? entry.history : []) if (day && day < segment.until) return segment;
  return entry;
}
/**
 * @param {object} packaged Bundled fallback. @param {object} remote Active loader snapshot.
 * @param {Record<string, object>} overrides User-filled prices keyed by normalized model.
 * @returns {object} Independent immutable query snapshot.
 */
function getEffectivePricing(packaged = pricingRegistrySpec.packaged || pricingRegistrySpec.hardcoded, remote = getRemoteConfig('pricing')?.config, overrides = {}) {
  const merged = remote?.models && typeof remote.models === 'object' ? {
    ...packaged,
    ...remote,
    models: {
      ...packaged.models,
      ...remote.models
    },
    aliases: {
      ...(packaged.aliases || {}),
      ...(remote.aliases || {})
    }
  } : packaged;
  const snapshot = structuredClone(merged);
  snapshot.models = { ...snapshot.models };
  snapshot.aliases = normalizeAliases(snapshot.aliases);
  for (const [rawKey, rates] of Object.entries(overrides || {})) {
    if (!validRates(rates)) continue;
    const key = normalizeKey(rawKey);
    if (!key || (!snapshot.models[key]?.own && validRates(snapshot.models[key]))) continue;
    // 官方已用别名指向有价模型：自填项不再覆盖别名（存储记录保留，不删）
    const target = snapshot.aliases[key];
    const targetKey = typeof target === 'string' && target.trim() ? normalizeKey(target.trim()) : null;
    if (targetKey && !snapshot.models[targetKey]?.own && validRates(snapshot.models[targetKey])) continue;
    snapshot.models[key] = {
      ...(snapshot.models[key]?.displayName ? { displayName: snapshot.models[key].displayName } : {}),
      ...Object.fromEntries(RATE_FIELDS.map(field => [field, rates[field]])),
      own: true
    };
  }
  return snapshot;
}
const safeToken = n => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
/**
 * @param {string} planId Plan id. @param {Array<object>} records Safe token records. @param {object} pricing Frozen snapshot.
 * @param {{routed?: boolean}} [options] routed：记录已按渠道规则归好（3.0.0），不再按来源和厂商筛
 * @returns {Promise<object>} Known subtotal, model costs and excluded diagnostics.
 */
async function aggregatePlanCosts(planId, records, pricing, { routed = false } = {}) {
  if (!routed && planId !== 'claude' && planId !== 'codex') throw Error('INVALID_PLAN');
  const {
    normalizeClaudeModelName,
    normalizeModelKey,
    resolveCanonicalName
  } = await import('../modelAlias.mjs');
  const keys = new Set(Object.keys(pricing.models || {}).map(normalizeModelKey));
  const aliases = normalizeAliases(pricing.aliases);
  const merged = new Map(),
    excluded = new Map();
  for (const record of records || []) {
    if (!routed && record.source && record.source !== planId) continue;
    const raw = typeof record.model === 'string' ? record.model : 'unknown';
    const normalized = normalizeClaudeModelName(raw);
    const canonical = resolveCanonicalName(normalized, aliases, keys);
    const key = normalizeModelKey(canonical);
    const tokens = {
      input: safeToken(record.input),
      output: safeToken(record.output),
      cacheRead: safeToken(record.cacheRead),
      cacheCreate: safeToken(record.cacheCreate)
    };
    const count = Object.values(tokens).reduce((s, n) => s + n, 0);
    if (!count) continue;
    if (!routed && !(planId === 'claude' ? /^claude-[a-z0-9]/ : /^gpt-[a-z0-9]/).test(key)) {
      const model = raw.slice(0, 200);
      const diagnostic = excluded.get(model) || {
        model,
        count: 0,
        tokens: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheCreate: 0
        }
      };
      diagnostic.count++;
      for (const field of Object.keys(tokens)) diagnostic.tokens[field] += tokens[field];
      excluded.set(model, diagnostic);
      continue;
    }
    const entry = pricing.models[key];
    const current = merged.get(key) || {
      key,
      name: entry?.displayName || canonical,
      entry: validRates(entry) ? entry : null,
      cost: 0
    };
    if (current.entry) {
      const rates = priceAt(current.entry, beijingDay(record.timestamp));
      current.cost += (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead + tokens.cacheCreate * rates.cacheWrite) / 1e6;
    }
    merged.set(key, current);
  }
  let total = 0,
    priced = 0;
  const models = [];
  for (const row of merged.values()) {
    const cost = row.entry ? row.cost : null;
    if (cost !== null) {
      total += cost;
      priced++;
    }
    const own = row.entry?.own === true;
    models.push({
      name: row.name,
      key: row.key,
      cost,
      own,
      ...(own ? { prices: Object.fromEntries(RATE_FIELDS.map(field => [field, row.entry[field]])) } : {})
    });
  }
  models.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || a.name.localeCompare(b.name));
  return {
    total: models.length && !priced ? null : total,
    models,
    missingCount: models.filter(m => m.cost === null).length,
    excludedModels: [...excluded.values()]
  };
}
/** @param {object} deps Trusted ledger and daily cache services. @returns {Function} Safe cycle query. */
function createPlanUsageQuery({
  ledger,
  daily,
  nowFn = () => new Date(),
  pricingFn = getEffectivePricing,
  earliestFn = async () => null
}) {
  return async (planId, cycleId) => {
    const snapshot = await ledger.getCycle(planId, cycleId);
    const cutoff = new Date(snapshot.cutoff);
    const pricing = pricingFn();
    const usage = await daily.query(planId, snapshot.cycle, cutoff);
    if(usage.pending)return {version:snapshot.plan.version,cycleId:snapshot.cycle.id,pending:true,total:null,models:[],cutoff:usage.cutoff||cutoff.toISOString(),dataRevision:usage.revision};
    const costs = await aggregatePlanCosts(planId, usage.records, pricing, { routed: usage.routed === true });
    let earliest = null;
    try {
      earliest = await earliestFn(planId);
    } catch {}
    const { start, end } = snapshot.cycle;
    return {
      ...costs,
      // 日志从这期中间才开始：数字不全，界面只说明、不下「没回本」的结论
      recordsFrom: typeof earliest === 'string' && earliest > start && earliest < end ? earliest : null,
      version: snapshot.plan.version,
      cycleId: snapshot.cycle.id,
      cutoff: usage.cutoff || cutoff.toISOString(),
      dataRevision: usage.revision,
      missingSource: usage.missingSource,
      metrics: usage.metrics,
      // 价格表统一是美元；人民币套餐在界面上按这个汇率换算
      exchangeRate: Number.isFinite(pricing.exchangeRate) && pricing.exchangeRate > 0 ? pricing.exchangeRate : null
    };
  };
}
/**
 * 「按量 / 未归套餐」和「待确认」：一段日期里没归到任何套餐、或分不清归哪个的用量，按渠道列出折合费用。
 * @param {object} deps statistics（getRangeRecords）、catalog（list）、pricingFn
 * @returns {Function} ({start, end}) => Promise<object>
 */
function createUnassignedQuery({ statistics, catalog, pricingFn = getEffectivePricing }) {
  const { routeRecords } = require('./planRouting');
  return async ({ start, end }) => {
    // 排在页面下面的一块：第一次打开时让各张卡的本期先算
    const range = await statistics.getRangeRecords(start, end, { urgent: false });
    const catalogSnapshot = catalog.list();
    const plans = catalogSnapshot.plans;
    const routed = routeRecords(range.records, plans, catalogSnapshot.payg);
    const pricing = pricingFn();
    const group = async records => {
      // 按渠道 + 没算进订阅的原因分组（同一渠道不同原因各算一行）
      const byChannel = new Map();
      for (const record of records) {
        const key = `${record.channel}|${record.reason || ''}`;
        let bucket = byChannel.get(key);
        if (!bucket) {
          bucket = { channel: record.channel, reason: record.reason, records: [] };
          byChannel.set(key, bucket);
        }
        bucket.records.push(record);
      }
      const rows = [];
      for (const { channel, reason, records: list } of byChannel.values()) {
        const costs = await aggregatePlanCosts('routed', list, pricing, { routed: true });
        const tokens = list.reduce((sum, r) => sum + safeToken(r.input) + safeToken(r.output) + safeToken(r.cacheRead) + safeToken(r.cacheCreate), 0);
        if (!tokens) continue;
        const [source, provider] = channel.split(':');
        rows.push({ channel, source, provider, tokens, total: costs.total, models: costs.models, missingCount: costs.missingCount, reason });
      }
      return rows.sort((a, b) => b.tokens - a.tokens || a.channel.localeCompare(b.channel) || String(a.reason).localeCompare(String(b.reason)));
    };
    return {
      unassigned: await group(routed.unassigned),
      ambiguous: await group(routed.ambiguous),
      failedSources: range.failedSources,
      legacyDays: range.legacyDays.length,
      pending: range.pending,
      cutoff: range.cutoff,
      dataRevision: range.revision,
      exchangeRate: Number.isFinite(pricing.exchangeRate) && pricing.exchangeRate > 0 ? pricing.exchangeRate : null
    };
  };
}
module.exports = {
  createUnassignedQuery,
  priceAt,
  getEffectivePricing,
  aggregatePlanCosts,
  createPlanUsageQuery
};
