import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import WorkbenchLayout from '../src/components/WorkbenchLayout'

const require = createRequire(import.meta.url)
const { getAntigravityIntegrationStatus } = require('../electron/handlers/registerAntigravityIntegrationHandlers')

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
  window.electronAPI = {
    getAntigravityIntegrationStatus: vi.fn().mockResolvedValue({ installed: false }),
    openExternalLink: vi.fn(),
  }
})
afterEach(() => {
  cleanup()
  document.documentElement.style.removeProperty('--font-np')
  delete document.documentElement.dataset.theme
})

describe('外观设置', () => {
  it('默认跟随系统变化，并允许锁定深色、持久化到下一次挂载', async () => {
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

    await waitFor(() => expect(window.electronAPI.getAntigravityIntegrationStatus).toHaveBeenCalled())
    fireEvent.change(screen.getByLabelText('界面字体'), { target: { value: 'mono' } })
    expect(document.documentElement.style.getPropertyValue('--font-np')).toContain('ui-monospace')
    view.unmount()
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    expect(screen.getByLabelText('显示模式')).toHaveValue('dark')
    expect(screen.getByLabelText('界面字体')).toHaveValue('mono')
    await waitFor(() => expect(screen.getByText(/未检测到插件文件/)).toBeInTheDocument())
  })

  it('插件检测只显示文件状态，安装说明走受控外链', async () => {
    render(<WorkbenchLayout activeModule="usage"><div /></WorkbenchLayout>)
    fireEvent.click(screen.getByRole('button', { name: /外观设置/ }))
    await waitFor(() => expect(screen.getByText(/未检测到插件文件/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /查看安装说明/ }))
    expect(window.electronAPI.openExternalLink).toHaveBeenCalledWith('https://github.com/nkjDSLcvanv/antigravity-codex-theme')
  })
})

describe('插件检测', () => {
  it('仅当安装器和 manifest 都在固定位置时才报告检测到文件', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codepal-integration-'))
    try {
      const dir = path.join(home, '.gemini', 'antigravity', 'codex-theme')
      fs.mkdirSync(path.join(dir, 'core'), { recursive: true })
      expect(getAntigravityIntegrationStatus(home).installed).toBe(false)
      fs.writeFileSync(path.join(dir, 'install.mjs'), '')
      fs.writeFileSync(path.join(dir, 'core', 'manifest.json'), '{}')
      expect(getAntigravityIntegrationStatus(home).installed).toBe(true)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
