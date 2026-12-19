/**
 * 应用根组件
 *
 * 负责：
 * - 始终渲染 WorkbenchLayout（含侧边栏），按活跃模块渲染对应页面（只组装，不写业务）
 * - 管理活跃模块状态（3.0.0 起只有用量监测、订阅管理两页），记住上次停在哪一页
 * - 同步主进程的新版提醒状态
 *
 * @module App
 */

import React, { useState, useEffect } from 'react'
import WorkbenchLayout from './components/WorkbenchLayout'
import UsageMonitorModule from './components/UsageMonitorModule'
import PlanManagementPage from './pages/PlanManagementPage'
import { setPricingOverride } from './store/costCalculator'

// 首次打开、或记住的页面已下线时进侧栏第一项（2026-09-19 用户定）
const DEFAULT_ACTIVE_MODULE = 'usage'
// 3.0.0 一期只留用量监测和订阅管理；记住的其他页面一律回落到用量监测
export const VALID_ACTIVE_MODULES = new Set(['usage', 'claude-usage'])
const INITIAL_APP_UPDATE_STATE = Object.freeze({
  checked: false,
  checking: false,
  hasUpdate: false,
  currentVersion: '',
  latestVersion: '',
  releaseUrl: '',
  releaseNotes: '',
  error: null,
  checkedAt: null,
})

/**
 * 读取上次访问的模块，并过滤已下线模块
 * @returns {'usage'|'claude-usage'}
 */
export function getInitialActiveModule() {
  const storedModule = localStorage.getItem('codepal-active-module')
  return VALID_ACTIVE_MODULES.has(storedModule) ? storedModule : DEFAULT_ACTIVE_MODULE
}

export default function App() {
  // 活跃模块：从 localStorage 恢复上次页面；已下线模块统一回落到默认页（用量监测）
  const [activeModule, setActiveModule] = useState(getInitialActiveModule)
  // Usage 页面是否已访问（已访问后保持挂载，支持后台继续汇总重周期）
  const [hasVisitedUsage, setHasVisitedUsage] = useState(false)
  // 应用更新状态：由主进程统一检查并推送，渲染层只负责展示
  const [appUpdateState, setAppUpdateState] = useState(INITIAL_APP_UPDATE_STATE)

  // 启动时、以及每次切页时异步加载最新 pricing 覆盖 import 的默认值（含订阅页里自填的价格，切回用量页就用上）
  // 失败静默，不影响应用运行（会 fallback 到打包的 pricing.json）
  const [, setPricingRevision] = useState(0)
  useEffect(() => {
    const loadRemotePricing = async () => {
      try {
        const result = await window.electronAPI.getPricingRegistry()
        if (result?.success && result.registry) {
          setPricingOverride(result.registry)
          setPricingRevision((n) => n + 1)
        }
      } catch (error) {
        console.warn('[cost] getPricingRegistry failed:', error?.message || error)
      }
    }
    loadRemotePricing()
  }, [activeModule])

  /**
   * 处理模块切换
   * 同时持久化到 localStorage，下次打开恢复上次页面
   * @param {string} moduleId - 模块 ID
   */
  const handleModuleChange = (moduleId) => {
    setActiveModule(moduleId)
    localStorage.setItem('codepal-active-module', moduleId)
  }

  useEffect(() => {
    if (activeModule === 'usage') {
      setHasVisitedUsage(true)
    }
  }, [activeModule])

  useEffect(() => {
    if (!window.electronAPI?.getAppUpdateState) return undefined

    let isDisposed = false

    const applyNextState = (nextState) => {
      if (isDisposed || !nextState) return
      setAppUpdateState((prev) => ({ ...prev, ...nextState }))
    }

    const loadInitialAppUpdateState = async () => {
      try {
        const nextState = await window.electronAPI.getAppUpdateState()
        applyNextState(nextState)
      } catch (error) {
        console.error('Error loading app update state:', error)
      }
    }

    loadInitialAppUpdateState()

    const unsubscribe = window.electronAPI.onAppUpdateState?.((nextState) => {
      applyNextState(nextState)
    }) || (() => {})

    return () => {
      isDisposed = true
      unsubscribe()
    }
  }, [])

  /**
   * 打开新版下载页
   */
  const handleUpdateClick = () => {
    window.electronAPI?.openAppUpdatePage?.().catch((error) => {
      console.error('Error opening update page:', error)
    })
  }

  // 始终渲染 WorkbenchLayout
  return (
    <div className="app">
      <WorkbenchLayout
        activeModule={activeModule}
        onModuleChange={handleModuleChange}
        appUpdate={appUpdateState}
        onDownloadUpdate={handleUpdateClick}
      >
        {(activeModule === 'usage' || hasVisitedUsage) && (
          <div className="keep-alive-wrapper" hidden={activeModule !== 'usage'}>
            <UsageMonitorModule isActive={activeModule === 'usage'} />
          </div>
        )}
        {activeModule === 'claude-usage' && <PlanManagementPage />}
      </WorkbenchLayout>

    </div>
  )
}
