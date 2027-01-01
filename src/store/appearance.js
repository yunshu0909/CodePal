/**
 * 外观设置：读写 localStorage、应用 data-theme / 字体、通知主进程 nativeTheme。
 * 读不到或认不出的值回落到跟随系统 / 系统默认；localStorage 抛错不影响这次生效。
 * @module store/appearance
 */
const APPEARANCE_KEY = 'codepal-appearance'
const FONT_KEY = 'codepal-font'
const APPEARANCE_MODES = ['system', 'light', 'dark']
const FONTS = Object.freeze({
  system: '',
  rounded: 'ui-rounded, "SF Pro Rounded", sans-serif',
  classic: 'Georgia, "Songti SC", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
})
function readChoice(key, choices, fallback) {
  try {
    const value = localStorage.getItem(key)
    return choices.includes(value) ? value : fallback
  } catch { return fallback }
}
function saveChoice(key, value) {
  try { localStorage.setItem(key, value) } catch { /* 这次已生效，只是下次打开不记得 */ }
}
export const readAppearance = () => readChoice(APPEARANCE_KEY, APPEARANCE_MODES, 'system')
export const readFont = () => readChoice(FONT_KEY, Object.keys(FONTS), 'system')
export const saveAppearance = (value) => saveChoice(APPEARANCE_KEY, value)
export const saveFont = (value) => saveChoice(FONT_KEY, value)
const darkQuery = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null)
/** 锁定模式直接用；跟随系统看系统的 prefers-color-scheme @returns {'light'|'dark'} */
export function resolveTheme(appearance, query = darkQuery()) {
  if (appearance === 'light' || appearance === 'dark') return appearance
  return query?.matches ? 'dark' : 'light'
}
export function applyTheme(appearance, query = darkQuery()) {
  const theme = resolveTheme(appearance, query)
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme
  return theme
}
export function applyFont(font) {
  if (typeof document === 'undefined') return
  const family = Object.prototype.hasOwnProperty.call(FONTS, font) ? FONTS[font] : ''
  if (family) document.documentElement.style.setProperty('--font-np', family)
  else document.documentElement.style.removeProperty('--font-np')
}
export function setMainAppearance(appearance) {
  const setMode = typeof window !== 'undefined' ? window.electronAPI?.setAppearanceMode : null
  if (typeof setMode !== 'function') return Promise.resolve(false)
  try {
    return Promise.resolve(setMode(appearance)).then((result) => result !== false).catch(() => false)
  } catch { return Promise.resolve(false) }
}
/** React 第一次渲染前先应用已存的显示模式和字体，并同步给主进程 @returns {{appearance: string, font: string}} */
export function applyInitialAppearance() {
  const appearance = readAppearance()
  const font = readFont()
  applyTheme(appearance)
  applyFont(font)
  void setMainAppearance(appearance)
  return { appearance, font }
}
