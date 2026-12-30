/**
 * 预加载脚本
 *
 * 负责：
 * - 通过 contextBridge 向渲染进程暴露安全的 API
 * - 封装 IPC 通信接口
 *
 * @module electron/preload
 */

const { contextBridge, ipcRenderer } = require('electron')

/**
 * Electron API 对象
 * 通过 contextBridge 暴露给渲染进程使用
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // Plan methods accept settings/actions or a server-provided cycle ID only.
  readPlan: (payload) => ipcRenderer.invoke('plan-read', payload),
  savePlan: (payload) => ipcRenderer.invoke('plan-save', payload),
  actPlan: (payload) => ipcRenderer.invoke('plan-action', payload),
  queryPlan: (payload) => ipcRenderer.invoke('plan-query', payload),
  setPlanCyclePrice: (payload) => ipcRenderer.invoke('plan-cycle-price', payload),
  refreshPlanPrice: (payload) => ipcRenderer.invoke('plan-price-refresh', payload),
  setPlanLocalPrice: (payload) => ipcRenderer.invoke('plan-price-set-local', payload),
  clearPlanLocalPrice: (payload) => ipcRenderer.invoke('plan-price-clear-local', payload),
  // 3.0.0 套餐清单：列出 / 添加 / 移走 / 改名改币种改渠道；未归套餐和待确认的用量
  listPlanCatalog: () => ipcRenderer.invoke('plan-catalog-list'),
  addPlan: (payload) => ipcRenderer.invoke('plan-catalog-add', payload),
  removePlan: (payload) => ipcRenderer.invoke('plan-catalog-remove', payload),
  updatePlan: (payload) => ipcRenderer.invoke('plan-catalog-update', payload),
  assignChannel: (payload) => ipcRenderer.invoke('plan-catalog-assign', payload),
  setChannelPayg: (payload) => ipcRenderer.invoke('plan-catalog-payg', payload),
  queryUnassignedUsage: (payload) => ipcRenderer.invoke('plan-unassigned', payload),
  getPlanKeyHints: () => ipcRenderer.invoke('plan-key-hints'),
  // 3.0.1 订阅往期：每期倍数与第几天回本
  planHistory: (payload) => ipcRenderer.invoke('plan-history', payload),
  // Legacy store APIs (for backward compatibility)

  /**
   * 获取存储值（兼容旧版本）
   * @param {string} key - 存储键名
   * @returns {Promise<any>} 存储的值
   */
  getStore: (key) => ipcRenderer.invoke('get-store', key),

  /**
   * 设置存储值（兼容旧版本）
   * @param {string} key - 存储键名
   * @param {any} value - 要存储的值
   * @returns {Promise<boolean>} 是否成功
   */
  setStore: (key, value) => ipcRenderer.invoke('set-store', key, value),

  /**
   * 删除存储值（兼容旧版本）
   * @param {string} key - 存储键名
   * @returns {Promise<boolean>} 是否成功
   */
  deleteStore: (key) => ipcRenderer.invoke('delete-store', key),

  // V0.6 Usage monitoring APIs

  aggregateUsageCalendar: (params) => ipcRenderer.invoke('aggregate-usage-calendar', params),
  onUsageStatisticsChanged: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('usage-statistics:changed', listener)
    return () => ipcRenderer.removeListener('usage-statistics:changed', listener)
  },
  onUsageCalendarProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('usage-calendar:progress', listener)
    return () => ipcRenderer.removeListener('usage-calendar:progress', listener)
  },

  getAntigravityIntegrationStatus: () => ipcRenderer.invoke('antigravity-integration:status'),

  // V1.9.8 外链导航防护

  /**
   * 请求在系统浏览器打开外链（渲染层唯一合法外链出口，协议白名单校验在主进程）
   * @param {string} url - 外链地址
   * @returns {Promise<{success: boolean, errorCode: string|null, error: string|null}>}
   */
  openExternalLink: (url) => ipcRenderer.invoke('open-external-link', url),

  /**
   * 获取当前生效的定价注册表（exchangeRate + models 定价表）
   * 来源优先级：userData cache（远程拉回的） > 打包 json > 硬编码兜底
   * @returns {Promise<{success: boolean, registry: object, source: string}>}
   */
  getPricingRegistry: () => ipcRenderer.invoke('pricing-registry:get'),

  // V1.2.9 应用更新提醒 APIs

  /**
   * 获取当前应用更新状态
   * @returns {Promise<{checked: boolean, checking: boolean, hasUpdate: boolean, currentVersion: string, latestVersion: string, releaseUrl: string, error: string|null, checkedAt: string|null}>}
   */
  getAppUpdateState: () => ipcRenderer.invoke('app-update:get-state'),

  /**
   * 打开新版下载页
   * @returns {Promise<{success: boolean, url: string}>}
   */
  openAppUpdatePage: () => ipcRenderer.invoke('app-update:open-release-page'),

  /**
   * 订阅「关于 CodePal」菜单项
   * @param {() => void} callback
   * @returns {() => void} 取消订阅
   */
  onShowAbout: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('app:show-about', handler)
    return () => ipcRenderer.removeListener('app:show-about', handler)
  },

  /**
   * 监听主进程推送的应用更新状态
   * @param {(state: Object) => void} callback - 状态更新回调
   * @returns {() => void}
   */
  onAppUpdateState: (callback) => {
    const handler = (_event, state) => callback(state)
    ipcRenderer.on('app-update:state', handler)
    return () => ipcRenderer.removeListener('app-update:state', handler)
  },

})
