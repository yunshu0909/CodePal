import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WorkbenchLayout from '../src/components/WorkbenchLayout'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(repoRoot, relative), 'utf8')

let listeners
let dark
let originalLocalStorage = null

function useFakeLocalStorage(overrides = {}) {
  if (!originalLocalStorage) originalLocalStorage = window.localStorage
  const fake = {
    length: 0,
    clear: vi.fn(),
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    key: vi.fn(() => null),
    ...overrides,
  }
  Object.defineProperty(window, 'localStorage', { value: fake, configurable: true })
  return fake
}

beforeEach(() => {
  localStorage.clear()
  originalLocalStorage = null
  listeners = new Set()
  dark = false
  window.matchMedia = vi.fn(() => ({
    get matches() { return dark },
    addEventListener: (_event, listener) => listeners.add(listener),
    removeEventListener: (_event, listener) => listeners.delete(listener),
  }))
  window.electronAPI = {}
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  if (originalLocalStorage) {
    Object.defineProperty(window, 'localStorage', { value: originalLocalStorage, configurable: true })
    originalLocalStorage = null
  }
  document.documentElement.style.removeProperty('--font-np')
  delete document.documentElement.dataset.theme
})

describe('外观设置', () => {
  it('没有主进程接口时照常跟随系统、锁定明暗、换字体并记住选择', () => {
    const view = render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    expect(document.documentElement.dataset.theme).toBe('light')
    dark = true
    act(() => listeners.forEach((listener) => listener()))
    expect(document.documentElement.dataset.theme).toBe('dark')

    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    fireEvent.change(screen.getByLabelText('显示模式'), { target: { value: 'dark' } })
    expect(localStorage.getItem('codepal-appearance')).toBe('dark')
    dark = false
    act(() => listeners.forEach((listener) => listener()))
    expect(document.documentElement.dataset.theme).toBe('dark')

    fireEvent.change(screen.getByLabelText('界面字体'), { target: { value: 'mono' } })
    expect(document.documentElement.style.getPropertyValue('--font-np')).toContain('ui-monospace')
    view.unmount()
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    expect(screen.getByLabelText('显示模式')).toHaveValue('dark')
    expect(screen.getByLabelText('界面字体')).toHaveValue('mono')
  })

  it('外观弹层只有显示模式和界面字体两项，不带插件检测和外链', () => {
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    expect(screen.getByLabelText('显示模式')).toBeVisible()
    expect(screen.getByLabelText('界面字体')).toBeVisible()
    expect(screen.queryByText(/Antigravity|插件|查看安装说明|重新检测/)).toBeNull()
  })

  it('插件检测的处理器、接线、界面和样式已全部移除', () => {
    const handlerFile = path.join(repoRoot, 'electron/handlers/registerAntigravityIntegrationHandlers.js')
    expect(fs.existsSync(handlerFile)).toBe(false)
    const pattern = /AntigravityIntegration|antigravity-integration|appearance-integration|antigravity-codex-theme|Antigravity 插件|nkjDSLcvanv/
    for (const relative of [
      'electron/main.js',
      'electron/preload.js',
      'src/components/WorkbenchLayout.jsx',
      'src/styles/workbench.css',
    ]) {
      expect(read(relative), `${relative} 不应再包含插件检测`).not.toMatch(pattern)
    }
  })

  it('存的选择读不到或认不出时回落到跟随系统和系统默认，不报错', async () => {
    localStorage.setItem('codepal-appearance', 'blue')
    localStorage.setItem('codepal-font', 'comic')
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    expect(screen.getByLabelText('显示模式')).toHaveValue('system')
    expect(screen.getByLabelText('界面字体')).toHaveValue('system')

    cleanup()
    document.body.innerHTML = ''
    localStorage.clear()
    const getItem = vi.fn(() => { throw new Error('denied') })
    useFakeLocalStorage({ getItem })
    expect(() => render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(getItem).toHaveBeenCalledWith('codepal-appearance')
  })

  it('存选择时 localStorage 抛错：这次照样生效，只是下次不记得', () => {
    const getItem = vi.fn(() => null)
    const setItem = vi.fn(() => { throw new Error('quota') })
    useFakeLocalStorage({ getItem, setItem })
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    expect(() => fireEvent.change(screen.getByLabelText('显示模式'), { target: { value: 'dark' } })).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByLabelText('显示模式')).toHaveValue('dark')
    expect(() => fireEvent.change(screen.getByLabelText('界面字体'), { target: { value: 'rounded' } })).not.toThrow()
    expect(document.documentElement.style.getPropertyValue('--font-np')).toContain('ui-rounded')
    expect(setItem).toHaveBeenCalledWith('codepal-appearance', 'dark')
    expect(setItem).toHaveBeenCalledWith('codepal-font', 'rounded')
    expect(getItem('codepal-appearance')).toBeNull()
  })

  it('React 渲染前先应用已存的模式和字体', async () => {
    localStorage.setItem('codepal-appearance', 'dark')
    localStorage.setItem('codepal-font', 'classic')
    dark = false
    window.electronAPI = { setAppearanceMode: vi.fn().mockResolvedValue(true) }
    const { applyInitialAppearance } = await import('../src/store/appearance')
    applyInitialAppearance()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.getPropertyValue('--font-np')).toContain('Georgia')
    await Promise.resolve()
    expect(window.electronAPI.setAppearanceMode).toHaveBeenCalledWith('dark')
    const mainSource = read('src/main.jsx')
    const applyAt = mainSource.indexOf('applyInitialAppearance')
    expect(applyAt).toBeGreaterThan(-1)
    expect(mainSource).toContain("from './store/appearance'")
    expect(applyAt).toBeLessThan(mainSource.indexOf('ReactDOM.createRoot'))
  })

  it('有主进程接口时把选择和锁定交给主进程，锁深色切回跟随系统后停在系统真实明暗', async () => {
    const systemDark = false
    let mediaDark = false
    listeners = new Set()
    window.matchMedia = vi.fn(() => ({
      get matches() { return mediaDark },
      addEventListener: (_event, listener) => listeners.add(listener),
      removeEventListener: (_event, listener) => listeners.delete(listener),
    }))
    window.electronAPI = {
      setAppearanceMode: vi.fn((mode) => new Promise((resolve) => {
        queueMicrotask(() => {
          mediaDark = mode === 'dark' ? true : mode === 'light' ? false : systemDark
          resolve(true)
        })
      })),
    }
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
    expect(window.electronAPI.setAppearanceMode).toHaveBeenLastCalledWith('system')

    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    fireEvent.change(screen.getByLabelText('显示模式'), { target: { value: 'dark' } })
    expect(window.electronAPI.setAppearanceMode).toHaveBeenLastCalledWith('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await act(async () => {})
    expect(mediaDark).toBe(true)

    fireEvent.change(screen.getByLabelText('显示模式'), { target: { value: 'system' } })
    expect(window.electronAPI.setAppearanceMode).toHaveBeenLastCalledWith('system')
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
    expect(mediaDark).toBe(false)
  })
})

describe('主进程外观接口', () => {
  it('只认 system、light、dark，其他值不改现在的模式也不报错', async () => {
    const { registerAppearanceHandlers } = require('../electron/handlers/registerAppearanceHandlers')
    const channels = {}
    const ipcMain = { handle: (channel, handler) => { channels[channel] = handler } }
    const nativeTheme = { themeSource: 'system' }
    registerAppearanceHandlers({ ipcMain, nativeTheme })
    const setMode = channels['appearance:set-mode']
    expect(setMode).toBeTypeOf('function')

    for (const value of ['light', 'dark', 'system']) {
      await setMode({}, value)
      expect(nativeTheme.themeSource).toBe(value)
    }
    nativeTheme.themeSource = 'dark'
    for (const value of ['blue', 'DARK', '', null, undefined, 1, 'dark ']) {
      expect(() => setMode({}, value)).not.toThrow()
      expect(nativeTheme.themeSource).toBe('dark')
    }
    await setMode({}, 'light')
    expect(nativeTheme.themeSource).toBe('light')
  })

  it('主进程注册接口、preload 暴露设置入口', () => {
    const mainSource = read('electron/main.js')
    expect(mainSource).toMatch(/const \{ app, BrowserWindow, ipcMain, shell, nativeTheme \} = require\('electron'\)/)
    expect(mainSource).toContain("require('./handlers/registerAppearanceHandlers')")
    expect(mainSource).toContain('registerAppearanceHandlers({ ipcMain, nativeTheme })')
    expect(read('electron/preload.js')).toContain("setAppearanceMode: (mode) => ipcRenderer.invoke('appearance:set-mode', mode)")
  })
})

describe('外观主题样式', () => {
  it('Mac 侧栏三种模式都透明；非 Mac 侧栏底色跟主题走', () => {
    const workbench = read('src/styles/workbench.css')
    expect(workbench).toMatch(/(?:^|\n)\.sidebar\s*\{[^}]*background:\s*var\(--chrome\)/)
    expect(workbench).toMatch(/(?:^|\n)\.is-mac\s+\.sidebar\s*\{[^}]*background:\s*transparent/)
    expect(workbench).not.toMatch(/:root\[data-theme="(?:light|dark)"\]\s+\.is-mac\s+\.sidebar/)
    const tokens = read('src/styles/design-tokens.css')
    const darkStart = tokens.indexOf(':root[data-theme="dark"]')
    const light = tokens.slice(0, darkStart)
    const dark = tokens.slice(darkStart)
    expect(light).toMatch(/--chrome:\s*#f2f2f5/)
    expect(dark).toMatch(/--chrome:\s*#1b1c20/)
  })

  it('边线用跟主题走的变量：浅色值照作者版本不变，深色换成可见的浅色边线', () => {
    const tokens = read('src/styles/design-tokens.css')
    const darkStart = tokens.indexOf(':root[data-theme="dark"]')
    const light = tokens.slice(0, darkStart)
    const dark = tokens.slice(darkStart)
    for (const declaration of [
      '--stroke: rgba(0, 0, 0, .12)',
      '--edge: rgba(0, 0, 0, .14)',
      '--edge-input: rgba(0, 0, 0, .2)',
      '--edge-soft: rgba(0, 0, 0, .08)',
      '--edge-primary: rgba(0, 0, 0, .1)',
    ]) {
      expect(light).toContain(declaration)
    }
    for (const declaration of [
      '--stroke: rgba(255, 255, 255, .14)',
      '--edge: rgba(255, 255, 255, .22)',
      '--edge-input: rgba(255, 255, 255, .28)',
      '--edge-soft: rgba(255, 255, 255, .12)',
      '--edge-primary: rgba(255, 255, 255, .18)',
    ]) {
      expect(dark).toContain(declaration)
    }

    const native = read('src/styles/native.css')
    expect(native).toContain('box-shadow: 0 0 0 .5px var(--edge), 0 1px 1px rgba(0, 0, 0, .06);')
    expect(native).toContain('box-shadow: 0 0 0 .5px var(--edge-primary), 0 1px 1px rgba(0, 0, 0, .08);')
    expect(native).toContain('box-shadow: inset 0 0 0 .5px var(--edge-input);')
    expect(native).toContain('box-shadow: 0 0 0 .5px var(--edge), 0 10px 30px rgba(0, 0, 0, .16);')
    expect(native).toContain('box-shadow: -.5px -.5px 0 var(--edge);')
    expect(native).toContain('box-shadow: inset 0 -.5px 0 var(--stroke);')
    expect(read('src/components/Modal/Modal.css')).toContain('box-shadow: 0 0 0 .5px var(--edge), 0 10px 30px rgba(0, 0, 0, .16);')
    expect(read('src/components/Modal/Modal.css')).toContain('background: var(--surface);')
    expect(read('src/components/Toast.css')).toContain('box-shadow: 0 0 0 .5px var(--edge), 0 10px 30px rgba(0, 0, 0, .16);')
    expect(read('src/components/SegmentedControl/SegmentedControl.css')).toContain('box-shadow: 0 0 0 .5px var(--edge), 0 1px 1px rgba(0, 0, 0, .06);')
    expect(read('src/pages/plan/plan.css')).toContain('box-shadow: inset 0 .5px 0 var(--edge-soft);')
    expect(read('src/pages/usage/calendar.css')).toContain('box-shadow:-.5px -.5px 0 var(--edge);')

    const workbench = read('src/styles/workbench.css')
    expect(workbench).toMatch(/(?:^|\n)\.sidebar\s*\{[^}]*box-shadow:\s*inset -0\.5px 0 0 var\(--stroke\)/)
    expect(workbench).not.toMatch(/:root\[data-theme="dark"\]\s+(?:\.sidebar|\.page-shell--native|\.modal-panel)/)
  })
})