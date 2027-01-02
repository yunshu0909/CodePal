/**
 * 按天存的用量统计：一天一个文件，另有一份 metadata；写的时候先写临时文件再改名
 * @module services/usageStatisticsStorage
 */
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { validDay } = require('./usageDates')

/** @param {string} home Tool home root. @returns {object} Atomic versioned disk storage. */
function createStatisticsStorage(home = os.homedir()) {
  const directory = path.join(home, '.ai-workbench', 'source-daily-stats')
  const filename = (key) => {
    if (key !== 'metadata' && !validDay(key)) throw Error('INVALID_DAY')
    return path.join(directory, key + '.json')
  }
  return {
    async read(key) {
      try {
        return JSON.parse(await fs.readFile(filename(key), 'utf8'))
      } catch (e) {
        if (e.code === 'ENOENT' || e instanceof SyntaxError) return null
        throw e
      }
    },
    async write(key, value) {
      await fs.mkdir(directory, { recursive: true })
      const destination = filename(key),
        temp = destination + '.' + randomUUID() + '.tmp'
      try {
        await fs.writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
        await fs.rename(temp, destination)
      } finally {
        await fs.unlink(temp).catch(() => {})
      }
    },
    async list() {
      try {
        return (await fs.readdir(directory))
          .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
          .map((n) => n.slice(0, 10))
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
    },
  }
}

module.exports = { createStatisticsStorage }
