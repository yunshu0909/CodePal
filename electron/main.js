/**
 * Electron 主进程
 *
 * 负责：
 * - 创建和管理应用窗口
 * - 处理 IPC 通信；各领域的 IPC 在 handlers/ 与 modules/ 里注册，这里只组装
 *
 * @module electron/main
 */

const { app, BrowserWindow, ipcMain, shell, nativeTheme } = require('electron')
const path = require('path')
const Store = require('electron-store').default
const os = require('os')
const dotenv = require('dotenv')

// V1.7：单实例锁——拒绝同机第二个 CodePal 启动（避免对同一 ~/.codex-switcher/ 并发读写）
// CJS 模块顶层的 `return` 等于早退本模块（Node 把文件包成函数 wrapper），所以后续 require 与 handler 注册不会发生。
// V1.7 P1-8 修复：dev 工作流允许多实例（设 ELECTRON_DEV_ALLOW_MULTI=1）
// 用 app.exit(0) 同步立退而不是 app.quit()（避免后续代码继续跑导致行为未定义）
const v17AllowMulti = !!process.env.ELECTRON_DEV_ALLOW_MULTI
const v17SingleInstanceLock = v17AllowMulti ? true : app.requestSingleInstanceLock()
if (!v17SingleInstanceLock) {
  // 以前这里悄悄退出，开发时正式版开着会以为 npm run dev 坏了
  console.error('[CodePal] 已经有一个 CodePal 在运行，本次启动退出。先退出正在运行的 CodePal；开发时要和它同时开，用 ELECTRON_DEV_ALLOW_MULTI=1 npm run dev')
  app.exit(0)
  // eslint-disable-next-line no-restricted-syntax
  return
}
// 第二实例尝试启动时把窗口聚焦回来（避免用户以为 CodePal 没响应）
// 注：mainWindow 在 line 89 用 let 声明，触发时已出 TDZ；移除多余的 typeof 检查
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed?.()) {
    if (mainWindow.isMinimized?.()) mainWindow.restore()
    mainWindow.focus?.()
  }
})

// 加载环境变量（从 .env 文件）
const ENV_FILE_PATH = path.resolve(__dirname, '..', '.env')
dotenv.config({ path: ENV_FILE_PATH })

const { installAppMenu, applyDevDockIcon } = require('./appMenu')
const { registerAppUpdateHandlers } = require('./handlers/registerAppUpdateHandlers')
const { registerAppearanceHandlers } = require('./handlers/registerAppearanceHandlers')
const { registerUsageAggregationHandlers } = require('./handlers/registerUsageAggregationHandlers')
const { setDshIsolatedRunner } = require('./services/usageLogScanService')
const { createDshWorkerRunner } = require('./services/dshUsageWorkerClient')
const { createSharedUsageStatistics, setUsageScanIsolatedRunner } = require('./services/sharedUsageStatistics')
const { createUsageScanWorkerPool } = require('./services/usageScanWorkerPool')
const { registerPricingRegistryHandlers } = require('./handlers/registerPricingRegistryHandlers')
const { registerPlanHandlers, isReservedPlanKey } = require('./ipc/registerPlanHandlers')
const { createPlanStoreService } = require('./services/plan/planStoreService')
const { createPlanDailySummaryService, createPlanEarliest } = require('./services/plan/planDailySummaryService')
const { createQuickEarliest } = require('./services/plan/planQuickEarliest')
const { createUsageStatisticsScheduler } = require('./services/usageStatisticsScheduler')
const { configureSharedStatistics } = require('./services/dailySummaryService')
const { createPlanUsageQuery, createUnassignedQuery, getEffectivePricing } = require('./services/plan/planUsageService')
const { createPlanHistory } = require('./services/plan/planHistoryService')
const { createPlanCatalogService } = require('./services/plan/planCatalogService')
const { readKeyHints } = require('./services/plan/keyHints')
const { createPlanPriceOverrideService } = require('./services/plan/planPriceOverrideService')
const { readPlanMetadata } = require('./services/plan/planMetadataService')
const {
  initRemoteConfig,
  refreshRemoteConfigInBackground,
  refreshRemoteConfigNow,
} = require('./services/remoteConfigLoader')
const { modelRegistrySpec } = require('./services/registries/modelRegistry')
const { pricingRegistrySpec } = require('./services/registries/pricingRegistry')
const { attachNavigationGuard, registerNavigationGuardHandlers } = require('./services/navigationGuardService')
const genericFileGuards = require('./services/genericFileGuards')
const { runLegacyProviderRegistryCleanup } = require('./services/legacyMcpCleanup')
const { createShutdownRegistry } = require('./services/appLifecycle')
const { drainConfigQueue } = require('./services/codexConfigOwner')

const store = new Store()
// usageStatistics 在下方创建；earliestFn 只在读取账本时才调用，届时已就绪
// 每张卡能归到的最早用量日（新套餐按渠道规则算）；planCatalog 在下面创建，调用时已就绪
const planEarliest = id => planEarliestFn(id)
const planLedger = createPlanStoreService({ store, metadataFn: readPlanMetadata, earliestFn: planEarliest })
const usageStatistics = createSharedUsageStatistics()
configureSharedStatistics(usageStatistics)
// 套餐清单（3.0.0）：有哪些套餐、按哪些渠道归用量
const planCatalog = createPlanCatalogService({
  store,
  // 账本里有周期的套餐不许改币种（历史订阅费按当时币种记的）
  hasCyclesFn: (id) => Boolean(store.get('planLedgerV1')?.plans?.[id]?.cycles?.length),
})
const planDaily = createPlanDailySummaryService({ statistics: usageStatistics, catalog: planCatalog })
// 第一次要翻完全部历史才知道：页面先用上次知道的，算出来不一样再叫它重读
const planEarliestFn = createQuickEarliest(createPlanEarliest({ statistics: usageStatistics, catalog: planCatalog }), {
  onLate: () => notifyUsageChanged(usageStatistics.snapshot()),
})
const planPriceOverrides = createPlanPriceOverrideService({ store })
const planPricing = () => getEffectivePricing(undefined, undefined, planPriceOverrides.list())
const planService = {
  ...planLedger,
  catalog: planCatalog,
  query: createPlanUsageQuery({ ledger: planLedger, daily: planDaily, pricingFn: planPricing, earliestFn: planEarliest }),
  // 一键刷新：拉云端价格并立即生效；found 按刷新后的有效价格（含自填）判断
  refreshPrice: async model => {
    const result = await refreshRemoteConfigNow(pricingRegistrySpec, { getUserDataPath: () => app.getPath('userData') })
    if (!result.success) throw Error(result.error || 'PRICE_REFRESH_FAILED')
    return { found: Boolean(planPricing().models?.[model]) }
  },
  setLocalPrice: async (model, prices) => { planPriceOverrides.set(model, prices); return {} },
  clearLocalPrice: async model => { planPriceOverrides.clear(model); return {} },
}
// 各渠道当前 key 的尾 4 位（只作提示，不当历史归属的证据）；原文不出主进程
planService.keyHints = () => readKeyHints()
planService.unassigned = createUnassignedQuery({ statistics: usageStatistics, catalog: planCatalog, pricingFn: planPricing })
planService.history = createPlanHistory({ ledger: planLedger, catalog: planCatalog, statistics: usageStatistics, pricingFn: planPricing, searchingFn: planEarliestFn.searching })
registerPlanHandlers({ ipcMain, service: planService })
const usageScheduler = createUsageStatisticsScheduler({statistics:usageStatistics,getCycles:async()=>{
  const cycles=[] // 每张卡最后一期：启动 tick 后只补这些，不扫全部历史
  const preheatCycles=[] // 每张卡账本里的全部周期：只供启动预热读缓存快照
  for(const {id} of planCatalog.list().plans){
    try{
      const result=await planLedger.readStored(id)
      const all=Array.isArray(result.plan?.cycles)?result.plan.cycles:[]
      for(const cycle of all)if(cycle?.start&&cycle?.end)preheatCycles.push(cycle)
      const latest=all.at(-1)
      if(latest)cycles.push(latest)
    }catch{/* 一张卡读不了不挡别的卡预热 */}
  }
  return {cycles,preheatCycles}
},onError:()=>console.warn('[usage-statistics] background update failed')})
function notifyUsageChanged(snapshot) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    try {
      window.webContents.send('usage-statistics:changed', snapshot)
    } catch {
      // Window may close during a batch.
    }
  }
}
usageStatistics.subscribe(notifyUsageChanged)

// 防止 EPIPE 错误导致崩溃（开发环境管道断开时）
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') return
  throw err
})
process.stderr.on('error', (err) => {
  if (err.code === 'EPIPE') return
  throw err
})

let mainWindow
/**
 * 创建主窗口
 * @returns {BrowserWindow} 创建的窗口实例
 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    minWidth: 720,
    minHeight: 500,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    // macOS：红绿灯放进侧栏顶部 52 高那一行的正中，侧栏透出系统毛玻璃。
    // Windows / Linux 没有红绿灯，隐藏标题栏会连最小化、关闭按钮一起没了，所以用系统自带标题栏。
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 20 }, vibrancy: 'under-window' }
      : {}),
  })

  // 全局导航防护：窗口永不离开应用页面，安全外链转系统浏览器
  attachNavigationGuard(mainWindow.webContents, {
    shell,
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    // 打包后只放行应用自己的入口页，其他本地 file: 地址一律拒绝
    appEntryPath: path.join(__dirname, '../dist/index.html'),
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Load the app
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(async () => {
  // 统计采样钟（含预热读缓存）在 app ready 后再启动：避免在 ready 前调用 utilityProcess.fork 等 Electron API
  void usageScheduler.start()
  // 应用菜单（「关于 CodePal」走应用内关于窗口）与开发时的 Dock 图标
  installAppMenu({ app, getMainWindow: () => mainWindow })
  applyDevDockIcon(app)

  // 一次性清理旧版本写进 Claude / Codex 配置的 provider_registry MCP（只动确认属于 CodePal 的条目；
  // 保格式、先备份；冲突下次启动再试）。后台执行，不阻塞启动
  runLegacyProviderRegistryCleanup({ homeDir: os.homedir(), store })
    .then((result) => { if (!result.skipped) console.log('[legacy-mcp-cleanup]', JSON.stringify(result)) })
    .catch((error) => console.warn('[legacy-mcp-cleanup] failed:', error?.message || error))

  const appUpdateHandlers = registerAppUpdateHandlers({
    ipcMain,
    app,
    shell,
    getMainWindow: () => mainWindow,
  })

  // 加载所有远程配置（cache > packaged > hardcoded），IPC 就绪前必须完成
  // 每个 registry 独立失败隔离：一个坏不影响其他
  const remoteConfigSpecs = [modelRegistrySpec, pricingRegistrySpec]
  const getUserDataPath = () => app.getPath('userData')

  for (const spec of remoteConfigSpecs) {
    try {
      const initResult = await initRemoteConfig(spec, { getUserDataPath })
      console.log(`[${spec.name}] loaded from ${initResult.source}, version=${initResult.version}`)
    } catch (error) {
      console.warn(`[${spec.name}] init failed:`, error?.message || error)
    }
  }

  registerPricingRegistryHandlers({ ipcMain, effectiveFn: planPricing })

  createWindow()

  // 启动后异步后台刷新所有 registry（不阻塞启动；结果下次启动才生效，避免 UI 中途跳变）
  setTimeout(() => {
    for (const spec of remoteConfigSpecs) {
      refreshRemoteConfigInBackground(spec, { getUserDataPath })
        .then((result) => {
          if (result.success) {
            console.log(`[${spec.name}] refreshed from ${result.source}, version=${result.version}`)
          } else {
            console.warn(`[${spec.name}] refresh skipped: ${result.error}`)
          }
        })
        .catch((error) => {
          console.warn(`[${spec.name}] refresh unexpected failure:`, error?.message || error)
        })
    }
  }, 2000)

  // 启动即检查一次新版本，先做提醒式更新，不在应用内直接下载安装。
  appUpdateHandlers.checkForUpdates().catch((error) => {
    console.warn('[app-update] startup check failed:', error?.message || error)
  })

})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// 退出前统一清理：各后台任务都在这里登记，整体最多等 3 秒，卡住的不阻塞退出
const shutdownRegistry = createShutdownRegistry({ timeoutMs: 3000 })
shutdownRegistry.register('usage-scheduler', () => usageScheduler.stop())
shutdownRegistry.register('dsh-worker', () => dshRunner.dispose())
shutdownRegistry.register('usage-scan-worker', () => usageScanRunner.dispose())
// 正在写的 Codex 配置（上面那次一次性清理）要等写完，不能写到一半被中断
shutdownRegistry.register('codex-config-writes', () => drainConfigQueue())

let shutdownFinished = false
let shutdownPromise = null
app.on('before-quit', (event) => {
  if (shutdownFinished) return
  event.preventDefault()
  // 清理进行中又收到退出请求（连按 ⌘Q）：拦下即可，清理完会统一退出一次
  if (shutdownPromise) return
  shutdownPromise = shutdownRegistry.shutdown()
    .then((report) => {
      const notDone = report.filter((item) => item.status !== 'done')
      if (notDone.length) console.warn('[shutdown] not clean:', JSON.stringify(notDone))
    })
    .finally(() => {
      shutdownFinished = true
      app.quit()
    })
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

// IPC handlers for data persistence (legacy - for backward compatibility)

/**
 * 获取存储值（兼容旧版本）
 * @param {Electron.IpcMainInvokeEvent} event - IPC 事件
 * @param {string} key - 存储键名
 * @returns {any} 存储的值
 */
ipcMain.handle('get-store', (event, key) => {
  // 渲染层只能读写用量目标的两个键（唯一调用方）；其余 store 数据由主进程自己的模块管理
  if (!genericFileGuards.isRendererStoreKey(key)) return undefined
  return store.get(key)
})

/**
 * 设置存储值（兼容旧版本）
 * @param {Electron.IpcMainInvokeEvent} event - IPC 事件
 * @param {string} key - 存储键名
 * @param {any} value - 要存储的值
 * @returns {boolean} 是否成功
 */
ipcMain.handle('set-store', (event, key, value) => {
  if (!genericFileGuards.isRendererStoreKey(key) || isReservedPlanKey(key)) return false
  store.set(key, value)
  return true
})

/**
 * 删除存储值（兼容旧版本）
 * @param {Electron.IpcMainInvokeEvent} event - IPC 事件
 * @param {string} key - 存储键名
 * @returns {boolean} 是否成功
 */
ipcMain.handle('delete-store', (event, key) => {
  if (!genericFileGuards.isRendererStoreKey(key) || isReservedPlanKey(key)) return false
  store.delete(key)
  return true
})

// DSH 用量扫描放到独立进程：原生 zstd 解压在本机会因内存状态触发 SIGTRAP，
// 隔离后子进程崩溃不影响主进程，只降级为本次窗口没有 DSH 数据。
const dshRunner = createDshWorkerRunner({ homeDir: os.homedir() })
setDshIsolatedRunner(dshRunner)

// Claude / Codex / agy / ZCode / Kimi / MiniMax 与 CodePal 后台日志扫描放到独立进程：
// 主进程不再被大文件同步解析卡住；子进程失败/超时/崩溃会 reject，由统计层记成该来源该天 failed。
// Claude 和 Codex 的会话最多，各用一个子进程，其余来源共用一个。
const usageScanRunner = createUsageScanWorkerPool({ homeDir: os.homedir() })
setUsageScanIsolatedRunner(usageScanRunner)

registerUsageAggregationHandlers({
  ipcMain,
  homeDir: os.homedir(),
  statistics: usageStatistics,
  nowFn: () => new Date()
})

/**
 * 注册外链导航防护 IPC handler（open-external-link）
 * 供应商配置 IPC 已断接线隔离（见 _disabled/api-config/），token 不再过渲染层
 */
registerNavigationGuardHandlers({ ipcMain, shell })
registerAppearanceHandlers({ ipcMain, nativeTheme })
