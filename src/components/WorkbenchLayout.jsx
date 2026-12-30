/**
 * WorkbenchLayout - 工作台布局组件（Native+ 窗口外壳）
 *
 * 负责：
 * - 左侧导航侧边栏：顶部 52 高留给 macOS 红绿灯，下面品牌头（点开「关于」）和分组导航；有新版时底部出一张新版卡
 * - 关于对话框、新版本对话框（品牌规则见设计总纲 3.19）
 * - macOS 上侧栏透出系统毛玻璃（主进程 vibrancy），其他平台退成纯灰底
 * - 模块切换与内容区渲染；新样式页面的 52 高工具栏由 PageShell native 提供，和红绿灯同一行
 * - 规则见 docs/design-operating-system.md 3.10「窗口外壳」
 *
 * @module components/WorkbenchLayout
 */

import React, { useEffect, useState } from 'react'
import '../styles/workbench.css'
import pkg from '../../package.json'
import brandLogo from '../assets/codepal-logo.png'
import { SIDEBAR_ICONS } from './sidebarIcons'
import Button from './Button/Button'
import Modal from './Modal/Modal'
import AboutDialog from './brand/AboutDialog'
import UpdateDialog from './brand/UpdateDialog'
import './brand/brand.css'

/** 是否 macOS（渲染时读，测试可以换 userAgent） */
const APPEARANCE_KEY = 'codepal-appearance'
const FONT_KEY = 'codepal-font'
const APPEARANCES = ['system', 'light', 'dark']
const FONTS = { system: '', rounded: 'ui-rounded, "SF Pro Rounded", sans-serif', classic: 'Georgia, "Songti SC", serif', mono: 'ui-monospace, "SF Mono", Menlo, monospace' }
const storedChoice = (key, choices, fallback) => {
  try {
    const value = localStorage.getItem(key)
    return choices.includes(value) ? value : fallback
  } catch { return fallback }
}

const isMac = () => typeof navigator !== 'undefined' && /Macintosh|Mac OS X/.test(navigator.userAgent)

/**
 * 工作台布局组件
 * @param {Object} props
 * @param {React.ReactNode} props.children - 内容区域要渲染的子元素
 * @param {'usage'|'claude-usage'} props.activeModule - 当前激活的模块
 * @param {function} props.onModuleChange - 模块切换回调函数
 * @param {object} [props.appUpdate] - 应用更新状态（hasUpdate / latestVersion / releaseNotes / checked / error）
 * @param {function} [props.onDownloadUpdate] - 「下载新版」：打开发布页
 * @returns {React.ReactElement}
 */
function WorkbenchLayout({ children, activeModule, onModuleChange, appUpdate, onDownloadUpdate }) {
  // 关于 / 新版本两个对话框；同一时间只开一个
  const [dialog, setDialog] = useState(null)
  const [appearance, setAppearance] = useState(() => storedChoice(APPEARANCE_KEY, APPEARANCES, 'system'))
  const [font, setFont] = useState(() => storedChoice(FONT_KEY, Object.keys(FONTS), 'system'))
  const [integration, setIntegration] = useState(null)
  const [integrationChecked, setIntegrationChecked] = useState(false)
  const [integrationRefresh, setIntegrationRefresh] = useState(0)

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme = appearance === 'system' ? (query?.matches ? 'dark' : 'light') : appearance
    }
    apply()
    if (appearance === 'system') query?.addEventListener?.('change', apply)
    return () => { query?.removeEventListener?.('change', apply) }
  }, [appearance])

  useEffect(() => {
    if (FONTS[font]) document.documentElement.style.setProperty('--font-np', FONTS[font])
    else document.documentElement.style.removeProperty('--font-np')
  }, [font])

  useEffect(() => {
    if (dialog !== 'appearance') return undefined
    let active = true
    if (!window.electronAPI?.getAntigravityIntegrationStatus) {
      setIntegrationChecked(true)
      return undefined
    }
    window.electronAPI.getAntigravityIntegrationStatus()
      .then((status) => { if (active) { setIntegration(status); setIntegrationChecked(true) } })
      .catch(() => { if (active) { setIntegration(null); setIntegrationChecked(true) } })
    return () => { active = false }
  }, [dialog, integrationRefresh])

  const changeAppearance = (value) => {
    setAppearance(value)
    localStorage.setItem(APPEARANCE_KEY, value)
  }
  const changeFont = (value) => {
    setFont(value)
    localStorage.setItem(FONT_KEY, value)
  }
  const update = appUpdate || {}
  const version = pkg.version

  // 菜单栏「关于 CodePal」也打开同一个关于对话框
  useEffect(() => window.electronAPI?.onShowAbout?.(() => setDialog('about')), [])

  /**
   * 分组导航配置
   * 3.0.0 一期只留「用量账单」一组：用量监测、订阅管理（2026-12-19 老板定）
   * 图标见 sidebarIcons.js（按模块 ID 取）
   * @type {Array<{label: string, items: Array<{id: string, label: string, macOnly?: boolean}>}>}
   */
  const navGroups = [
    {
      label: '用量账单',
      items: [
        { id: 'usage', label: '用量监测' },
        { id: 'claude-usage', label: '订阅管理' }
      ]
    }
  ]

  // 只有 macOS 有系统毛玻璃（其他平台侧栏用纯灰底）；只在 Mac 上显示的导航项也按它过滤
  const mac = isMac()

  /**
   * 处理导航项点击
   * @param {string} moduleId - 模块 ID
   */
  const handleNavClick = (moduleId) => {
    if (moduleId !== activeModule && onModuleChange) {
      onModuleChange(moduleId)
    }
  }

  return (
    <div className={`workbench-layout${mac ? ' is-mac' : ''}`}>
      {/* 左侧边栏：全高；macOS 上透出系统毛玻璃 */}
      <aside className="sidebar">
        {/* 红绿灯那一行：52 高，和新样式页面的工具栏同一行，可拖拽窗口 */}
        <div className="sidebar-titlebar" />

        {/* 品牌头：点开「关于 CodePal」 */}
        <button type="button" className="brand-head" aria-label="关于 CodePal" onClick={() => setDialog('about')}>
          <img className="brand-head__icon" src={brandLogo} alt="" />
          <span className="brand-wordmark">CodePal</span>
        </button>

        {/* 分组导航 */}
        <nav className="sidebar-nav">
          {navGroups.map((group) => (
            <div key={group.label} className="nav-group">
              <div className="nav-group-label">{group.label}</div>
              {group.items.filter((item) => !item.macOnly || mac).map((item) => {
                const icon = SIDEBAR_ICONS[item.id]
                return (
                  <button
                    key={item.id}
                    className={`nav-item ${activeModule === item.id ? 'active' : ''}`}
                    onClick={() => handleNavClick(item.id)}
                  >
                    <span className="nav-icon" style={{ '--c': icon?.color }} aria-hidden="true">
                      {icon && <svg viewBox="0 0 16 16"><path d={icon.path} /></svg>}
                    </span>
                    <span className="nav-label">{item.label}</span>
                    {item.beta && <span className="nav-badge-beta">Beta</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        <button type="button" className="sidebar-settings" onClick={() => setDialog('appearance')}>
          <span aria-hidden="true">◐</span> 外观设置
        </button>

        {/* 底部：平时空着；有新版时出一张新版卡 */}
        {update.hasUpdate && (
          <div className="brand-update-card np-scope">
            <div className="brand-update-card__text">新版本 <b>{update.latestVersion}</b> 已发布</div>
            <Button size="sm" variant="primary" onClick={() => setDialog('update')}>查看更新</Button>
          </div>
        )}
      </aside>

      {/* 右侧内容区：顶部不再留标题栏占位，新样式页面的工具栏直接顶到窗口上沿 */}
      <div className="content-column">
        <div className="content-drag" aria-hidden="true" />
        <main className="content-area">
          {children}
        </main>
      </div>

      <Modal open={dialog === 'appearance'} onClose={() => setDialog(null)} title="外观设置" size="sm">
        <div className="appearance-settings">
          <label htmlFor="appearance-mode">显示模式</label>
          <select id="appearance-mode" value={appearance} onChange={(event) => changeAppearance(event.target.value)}>
            <option value="system">跟随系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select>
          <label htmlFor="appearance-font">界面字体</label>
          <select id="appearance-font" value={font} onChange={(event) => changeFont(event.target.value)}>
            <option value="system">系统默认</option>
            <option value="rounded">圆润无衬线</option>
            <option value="classic">经典衬线</option>
            <option value="mono">等宽字体</option>
          </select>
          <div className="appearance-integration">
            <b>Antigravity 插件</b>
            <p>{!integrationChecked ? '正在检测本机插件…' : integration?.installed ? '检测到本机插件文件；请在 Antigravity 内确认插件正在运行。' : integration ? '未检测到插件文件。安装与启用需要在 Antigravity 中完成。' : '无法检测插件，请在桌面版中重试。'}</p>
            <button type="button" onClick={() => window.electronAPI?.openExternalLink?.('https://github.com/nkjDSLcvanv/antigravity-codex-theme')}>查看安装说明 ↗</button>
            <button type="button" onClick={() => { setIntegrationChecked(false); setIntegrationRefresh((value) => value + 1) }}>重新检测</button>
          </div>
        </div>
      </Modal>
      <AboutDialog
        open={dialog === 'about'}
        onClose={() => setDialog(null)}
        version={version}
        update={update}
        onShowUpdate={() => setDialog('update')}
      />
      <UpdateDialog
        open={dialog === 'update'}
        onClose={() => setDialog(null)}
        currentVersion={version}
        latestVersion={update.latestVersion}
        releaseNotes={update.releaseNotes}
        onDownload={() => onDownloadUpdate?.()}
      />
    </div>
  )
}

export default WorkbenchLayout
