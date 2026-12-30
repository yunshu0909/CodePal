const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const INTEGRATION_URL = 'https://github.com/nkjDSLcvanv/antigravity-codex-theme'

function getAntigravityIntegrationStatus(home = os.homedir()) {
  const directory = path.join(home, '.gemini', 'antigravity', 'codex-theme')
  const installed = fs.existsSync(path.join(directory, 'install.mjs')) &&
    fs.existsSync(path.join(directory, 'core', 'manifest.json'))
  return { installed, directory, documentationUrl: INTEGRATION_URL }
}

function registerAntigravityIntegrationHandlers({ ipcMain }) {
  ipcMain.handle('antigravity-integration:status', () => getAntigravityIntegrationStatus())
}

module.exports = { getAntigravityIntegrationStatus, registerAntigravityIntegrationHandlers }
