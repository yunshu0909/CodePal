/**
 * Atomic Plan ledger storage.
 * - One global queue for both cards sharing an electron-store envelope.
 * - Persist operation identities and publish only after successful writes.
 * - Reads also backfill estimated history once the source's earliest usage is known.
 * @module electron/services/plan/planStoreService
 */
const {
  beijingDate,
  validDate,
  validateDraft,
  reconcilePlan,
  savePlan,
  performPlanAction,
  backfillPlan,
  setCyclePrice
} = require('./planCycleService');
const { validPlanIdShape } = require('./planCatalogService');
const LEDGER_KEY = 'planLedgerV1';
const EARLIEST_TIMEOUT_MS = 2_000;
const emptyPlan = () => ({
  cycles: [],
  version: 0,
  stopped: false
});
const unknownMetadata = () => ({
  type: '未知',
  suggestedPrice: null,
  suggestedBillingDay: null
});
// 3.0.0 起套餐可以自己加：升级前的 claude / codex 加上新建的 p- 开头 id
const validPlanId = id => validPlanIdShape(id);
function checkPlan(p) {
  if (!p || !Array.isArray(p.cycles) || !Number.isInteger(p.version) || p.version < 0 || typeof p.stopped !== 'boolean') throw Error('INVALID_LEDGER');
  if (p.cycles.length) validateDraft(p);
  let priorEnd = null;
  const ids = new Set();
  for (const c of p.cycles) {
    if (typeof c.id !== 'string' || !c.id || ids.has(c.id) || !validDate(c.start) || !validDate(c.end) || c.end <= c.start || typeof c.price !== 'number' || !Number.isFinite(c.price) || c.price <= 0 || c.estimated !== undefined && typeof c.estimated !== 'boolean' || priorEnd && c.start < priorEnd) throw Error('INVALID_LEDGER');
    ids.add(c.id);
    priorEnd = c.end;
  }
}
/** @param {object} dependencies Store and frozen clock; metadata is injected. @returns {object} Plan service. */
function createPlanStoreService({
  store,
  nowFn = () => new Date(),
  metadataFn = async () => unknownMetadata(),
  earliestFn = async () => null
}) {
  let queue = Promise.resolve();
  let writeEpoch = 0;
  const ledgerReads = new Map();
  const earliestReads = new Map();
  const metadataReads = new Map();
  const serialize = fn => {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  };
  function load() {
    const stored = store.get(LEDGER_KEY);
    if (stored === undefined) return {
      schemaVersion: 1,
      plans: {
        claude: emptyPlan(),
        codex: emptyPlan()
      },
      operations: []
    };
    const ledger = structuredClone(stored);
    if (!ledger || ledger.schemaVersion !== 1 || !ledger.plans || Object.keys(ledger.plans).some(id => !validPlanId(id)) || ledger.operations !== undefined && !Array.isArray(ledger.operations)) throw Error('INVALID_LEDGER');
    for (const id of ['claude', 'codex']) ledger.plans[id] ??= emptyPlan();
    for (const id of Object.keys(ledger.plans)) checkPlan(ledger.plans[id]);
    ledger.operations ??= [];
    if (ledger.operations.some(o => !o || !validPlanId(o.planId) || typeof o.operationId !== 'string' || !o.operationId || o.operationId.length > 200 || typeof o.kind !== 'string')) throw Error('INVALID_LEDGER');
    return ledger;
  }
  function guard(id, operationId, options, p) {
    if (!validPlanId(id)) throw Error('INVALID_PLAN');
    if (operationId !== null && (typeof operationId !== 'string' || !operationId || operationId.length > 200)) throw Error('INVALID_OPERATION');
    if (options?.expectedVersion !== undefined && options.expectedVersion !== p.version) throw Error('PLAN_CONFLICT');
    if (options?.cycleId !== undefined && options.cycleId !== p.cycles.at(-1)?.id) throw Error('PLAN_CONFLICT');
  }
  async function publish(id, transform, {
    operationId = null,
    kind = 'read',
    options = {}
  } = {}) {
    // Advance at enqueue time, including failed writes; later reads never join a prewrite read.
    if (kind !== 'read') writeEpoch += 1;
    return serialize(async () => {
      const ledger = load();
      if (!validPlanId(id)) throw Error('INVALID_PLAN');
      // 新加的套餐第一次读写时账本里还没有它
      const p = ledger.plans[id] ?? emptyPlan();
      const instant = new Date(nowFn());
      const cutoff = instant.toISOString();
      const today = beijingDate(instant);
      const already = operationId && ledger.operations.some(o => o.planId === id && o.operationId === operationId);
      if (already) return {
        plan: structuredClone(p),
        today,
        cutoff,
        changed: false,
        duplicate: true
      };
      guard(id, operationId, options, p);
      const next = await transform(p, today);
      checkPlan(next);
      const changed = JSON.stringify(next) !== JSON.stringify(p);
      if (changed) {
        next.version = p.version + 1;
        ledger.plans[id] = next;
        if (operationId) ledger.operations.push({
          planId: id,
          operationId,
          kind
        });
        await store.set(LEDGER_KEY, ledger);
      }
      return {
        plan: structuredClone(changed ? next : p),
        today,
        cutoff,
        changed,
        duplicate: false
      };
    });
  }
  async function withMetadata(id, fn) {
    const snapshot = await fn;
    let metadata = unknownMetadata();
    try {
      metadata = await inFlight(metadataReads, id, () => metadataFn(id));
    } catch {}
    return {
      ...snapshot,
      metadata
    };
  }
  // Bound each caller's wait without cancelling or duplicating the shared discovery.
  // Failure or timeout skips this backfill; the next read can discover history again.
  async function earliestOf(id) {
    let deadline;
    try {
      const pending = inFlight(earliestReads, id, () => earliestFn(id));
      const expired = new Promise(resolve => {
        deadline = setTimeout(() => resolve(null), EARLIEST_TIMEOUT_MS);
        deadline.unref?.();
      });
      return await Promise.race([pending, expired]);
    } catch {
      return null;
    } finally {
      clearTimeout(deadline);
    }
  }
  function inFlight(map, key, run) {
    let pending = map.get(key);
    if (!pending) {
      pending = Promise.resolve().then(run).finally(() => {
        if (map.get(key) === pending) map.delete(key);
      });
      map.set(key, pending);
    }
    return pending.then(value => structuredClone(value));
  }
  // Reserve the authority-queue slot immediately, before awaiting historical discovery.
  function readLedger(id) {
    if (!validPlanId(id)) return Promise.reject(Error('INVALID_PLAN'));
    const key = JSON.stringify([id, beijingDate(new Date(nowFn())), writeEpoch]);
    let pending = ledgerReads.get(key);
    if (!pending) {
      const earliest = earliestOf(id);
      pending = publish(id, async (p, today) => backfillPlan(reconcilePlan(p, today), await earliest))
        .finally(() => {
          if (ledgerReads.get(key) === pending) ledgerReads.delete(key);
        });
      ledgerReads.set(key, pending);
    }
    return pending.then(snapshot => structuredClone(snapshot));
  }
  return {
    readLedger,
    // 只读账本里已有的周期（到期的照样续上），不找最早日：应用启动时用，不能为补历史等着
    readStored: id => publish(id, reconcilePlan),
    read: id => withMetadata(id, readLedger(id)),
    save: async (id, draft, operationId, options) => {
      const renewalOnly = draft && Object.keys(draft).length === 1 && typeof draft.autoRenew === 'boolean';
      if (!renewalOnly) validateDraft(draft);
      if (Object.keys(draft).some(k => !['price', 'billingDay', 'autoRenew'].includes(k))) throw Error('INVALID_SETTINGS');
      return withMetadata(id, publish(id, (p, today) => renewalOnly ? reconcilePlan({...p,autoRenew:draft.autoRenew},today) : savePlan(p, draft, today), {
        operationId,
        kind: 'save',
        options
      }));
    },
    setCyclePrice: (id, cycleId, price, operationId, options) => withMetadata(id, publish(id, p => setCyclePrice(p, cycleId, price), {
      operationId,
      kind: 'cycle-price',
      options
    })),
    act: (id, action, operationId, options) => withMetadata(id, publish(id, (p, today) => performPlanAction(p, action, today), {
      operationId,
      kind: action,
      options
    })),
    getCycle: async (id, cycleId) => {
      const s = await publish(id, reconcilePlan);
      const c = s.plan.cycles.find(x => x.id === cycleId);
      if (!c) throw Error('INVALID_CYCLE');
      return {
        ...s,
        cycle: structuredClone(c)
      };
    }
  };
}
module.exports = {
  LEDGER_KEY,
  emptyPlan,
  validPlanId,
  createPlanStoreService
};
