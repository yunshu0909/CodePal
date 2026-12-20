/**
 * Plan IPC boundary.
 * - Fixed plan IDs, legal form fields and existing server cycle identities.
 * - Stable error codes; never forward reader/scanner exception text.
 * @module electron/ipc/registerPlanHandlers
 */
const {
  validPlanId
} = require('../services/plan/planStoreService');
const fields = {
  read: ['planId', 'includeMetadata'],
  save: ['planId', 'price', 'billingDay', 'autoRenew', 'operationId', 'expectedVersion'],
  action: ['planId', 'action', 'operationId', 'expectedVersion', 'cycleId'],
  query: ['planId', 'cycleId'],
  'cycle-price': ['planId', 'cycleId', 'price', 'operationId', 'expectedVersion'],
  history: ['planId']
};
// 价格通道不带 planId：价格是全局的，两张卡共用
const priceFields = {
  'price-refresh': ['model'],
  'price-set-local': ['model', 'input', 'output', 'cacheRead', 'cacheWrite'],
  'price-clear-local': ['model']
};
const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const priceErrors = {
  'price-refresh': 'PLAN_PRICE_REFRESH_FAILED',
  'price-set-local': 'PLAN_PRICE_SAVE_FAILED',
  'price-clear-local': 'PLAN_PRICE_SAVE_FAILED'
};
const goodOperation = id => typeof id === 'string' && id.length > 0 && id.length <= 200;
function valid(kind, p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || !validPlanId(p.planId) || Object.keys(p).some(k => !fields[kind].includes(k))) return false;
  if (kind === 'read' && p.includeMetadata !== undefined && typeof p.includeMetadata !== 'boolean') return false;
  if (p.expectedVersion !== undefined && (!Number.isInteger(p.expectedVersion) || p.expectedVersion < 0)) return false;
  if (kind === 'save' && !Object.hasOwn(p, 'price') && !Object.hasOwn(p, 'billingDay')) return typeof p.autoRenew === 'boolean' && goodOperation(p.operationId);
  if (kind === 'save') return typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0 && Number.isInteger(p.billingDay) && p.billingDay >= 1 && p.billingDay <= 31 && typeof p.autoRenew === 'boolean' && goodOperation(p.operationId);
  if (kind === 'action') return ['renew', 'stop', 'restart'].includes(p.action) && goodOperation(p.operationId) && (p.cycleId === undefined || goodOperation(p.cycleId));
  if (kind === 'query') return goodOperation(p.cycleId);
  if (kind === 'cycle-price') return goodOperation(p.cycleId) && typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0 && goodOperation(p.operationId);
  return true;
}
function validPrice(kind, p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !priceFields[kind].includes(k)) || !goodOperation(p.model)) return false;
  if (kind === 'price-set-local') return RATE_FIELDS.every(f => typeof p[f] === 'number' && Number.isFinite(p[f]) && p[f] >= 0);
  return true;
}
/** @param {unknown} key Legacy generic store argument. @returns {boolean} Reject direct Plan ledger/cache access through generic store writes. */
function isReservedPlanKey(key) {
  return typeof key !== 'string' || ['planLedgerV1', 'planDailySummaryV1', 'planPriceOverridesV1', 'planCatalogV1'].some(name => key === name || key.startsWith(name + '.') || key.startsWith(name + '['));
}
const validDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
const catalogFields = {
  'catalog-list': [],
  'catalog-add': ['templateId', 'name', 'currency'],
  'catalog-remove': ['planId'],
  'catalog-update': ['planId', 'name', 'currency', 'routes'],
  'catalog-assign': ['planId', 'source', 'provider'],
  'catalog-payg': ['source', 'provider', 'payg'],
  unassigned: ['start', 'end'],
  'key-hints': []
};
/** @param {string} kind @param {unknown} p @returns {boolean} 套餐清单 / 未归套餐通道的入参形状（细节校验在服务里） */
function validCatalog(kind, p) {
  if (kind === 'catalog-list' || kind === 'key-hints') return p === undefined || (p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length === 0);
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !catalogFields[kind].includes(k))) return false;
  if (kind === 'catalog-add') return typeof p.templateId === 'string' && (p.name === undefined || typeof p.name === 'string') && (p.currency === undefined || typeof p.currency === 'string');
  if (kind === 'catalog-remove') return validPlanId(p.planId);
  if (kind === 'catalog-update') return validPlanId(p.planId) && (p.name === undefined || typeof p.name === 'string') && (p.currency === undefined || typeof p.currency === 'string') && (p.routes === undefined || Array.isArray(p.routes));
  if (kind === 'catalog-assign') return validPlanId(p.planId) && typeof p.source === 'string' && (p.provider === undefined || typeof p.provider === 'string');
  if (kind === 'catalog-payg') return typeof p.source === 'string' && (p.provider === undefined || typeof p.provider === 'string') && typeof p.payg === 'boolean';
  if (kind === 'unassigned') return validDay(p.start) && validDay(p.end) && p.start < p.end;
  return false;
}
/** @param {object} deps Electron ipcMain and trusted service. @returns {void} Register plan and price handlers. */
function registerPlanHandlers({
  ipcMain,
  service
}) {
  if (service.catalog) {
    for (const kind of Object.keys(catalogFields)) {
      ipcMain.handle('plan-' + kind, async (_event, p) => {
        if (!validCatalog(kind, p)) return { success: false, error: 'INVALID_INPUT' };
        try {
          let data;
          if (kind === 'catalog-list') data = { ...service.catalog.list(), templates: service.catalog.templates() };
          else if (kind === 'catalog-add') data = await service.catalog.add({ templateId: p.templateId, name: p.name, currency: p.currency });
          else if (kind === 'catalog-remove') data = await service.catalog.remove(p.planId);
          else if (kind === 'catalog-update') data = await service.catalog.update(p.planId, { name: p.name, currency: p.currency, routes: p.routes });
          else if (kind === 'key-hints') data = await service.keyHints();
          else if (kind === 'catalog-assign') data = await service.catalog.assign(p.planId, { source: p.source, provider: p.provider });
          else if (kind === 'catalog-payg') data = await service.catalog.setPayg(p.source, p.provider, p.payg);
          else data = await service.unassigned({ start: p.start, end: p.end });
          return { success: true, data };
        } catch (error) {
          if (error?.message === 'CURRENCY_LOCKED') return { success: false, error: 'CURRENCY_LOCKED' };
          return { success: false, error: `PLAN_${kind.toUpperCase().replace(/-/g, '_')}_FAILED` };
        }
      });
    }
  }
  for (const kind of Object.keys(fields)) {
    ipcMain.handle('plan-' + kind, async (_event, p) => {
      if (!valid(kind, p)) return {
        success: false,
        error: 'INVALID_INPUT'
      };
      try {
        let data;
        if (kind === 'read') {
          data = p.includeMetadata === false
            ? await service.readLedger(p.planId)
            : await service.read(p.planId);
        } else if (kind === 'save') data = await service.save(p.planId, {
          ...(Object.hasOwn(p, 'price') ? {price:p.price,billingDay:p.billingDay} : {}),
          autoRenew: p.autoRenew
        }, p.operationId, {
          expectedVersion: p.expectedVersion
        });else if (kind === 'action') data = await service.act(p.planId, p.action, p.operationId, {
          expectedVersion: p.expectedVersion,
          cycleId: p.cycleId
        });else if (kind === 'cycle-price') data = await service.setCyclePrice(p.planId, p.cycleId, p.price, p.operationId, {
          expectedVersion: p.expectedVersion
        });else if (kind === 'history') data = await service.history(p.planId);else data = await service.query(p.planId, p.cycleId);
        return {
          success: true,
          data
        };
      } catch (error) {
        return {
          success: false,
          error: error?.message === 'PLAN_CONFLICT' ? 'PLAN_CONFLICT' : `PLAN_${kind.toUpperCase().replace('-', '_')}_FAILED`
        };
      }
    });
  }
  for (const kind of Object.keys(priceFields)) {
    ipcMain.handle('plan-' + kind, async (_event, p) => {
      if (!validPrice(kind, p)) return {
        success: false,
        error: 'INVALID_INPUT'
      };
      try {
        let data;
        if (kind === 'price-refresh') data = await service.refreshPrice(p.model);else if (kind === 'price-set-local') data = await service.setLocalPrice(p.model, Object.fromEntries(RATE_FIELDS.map(f => [f, p[f]])));else data = await service.clearLocalPrice(p.model);
        return {
          success: true,
          data
        };
      } catch {
        return {
          success: false,
          error: priceErrors[kind]
        };
      }
    });
  }
}
module.exports = {
  registerPlanHandlers,
  isReservedPlanKey
};
