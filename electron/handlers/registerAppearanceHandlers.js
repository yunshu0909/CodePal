/**
 * 外观设置 IPC 注册模块：appearance:set-mode → nativeTheme.themeSource。
 * 只认 system / light / dark；其他值忽略、不报错、不改当前模式。
 * @module electron/handlers/registerAppearanceHandlers
 */
const THEME_SOURCES = ['system', 'light', 'dark']
function registerAppearanceHandlers({ ipcMain, nativeTheme }) {
  ipcMain.handle('appearance:set-mode', (_event, mode) => {
    if (!THEME_SOURCES.includes(mode)) return false
    nativeTheme.themeSource = mode
    return true
  })
}
module.exports = { registerAppearanceHandlers }
