import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WorkbenchLayout from '../src/components/WorkbenchLayout'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let listeners
let dark
beforeEach(() => {
  localStorage.clear()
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
  document.documentElement.style.removeProperty('--font-np')
  delete document.documentElement.dataset.theme
})

describe('外观设置', () => {
  it('默认跟随系统变化，并允许锁定深色、持久化到下一次挂载', () => {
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
      const source = fs.readFileSync(path.join(repoRoot, relative), 'utf8')
      expect(source, `${relative} 不应再包含插件检测`).not.toMatch(pattern)
    }
  })
})