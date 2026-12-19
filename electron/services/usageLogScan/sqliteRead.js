/**
 * 用量日志扫描 · SQLite 只读打开工具
 *
 * 负责：用内置 node:sqlite 只读打开各工具本机的 SQLite 用量库；
 * 只读打开失败（被占用、WAL 只读打不开等）时把库及同名 -wal/-shm 复制到
 * 临时目录再读副本，读完必删临时目录。绝不写原库。
 *
 * @module electron/services/usageLogScan/sqliteRead
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')

/**
 * 判断错误是否是文件不存在
 * @param {unknown} error
 * @returns {boolean}
 */
function isMissingFileError(error) {
  return Boolean(error && error.code === 'ENOENT')
}

/**
 * 构造带 code 'ENOENT' 的文件不存在错误
 * @param {string} file
 * @returns {Error}
 */
function createMissingFileError(file) {
  const error = new Error(`SQLite database not found: ${file}`)
  error.code = 'ENOENT'
  return error
}

/**
 * 安静关闭数据库句柄
 * @param {object|null|undefined} db
 */
function closeQuietly(db) {
  if (!db) return
  try {
    db.close()
  } catch {
    // 关闭失败不覆盖调用方的原始结果/错误
  }
}

/**
 * 在临时目录复制一份库（含同名 -wal/-shm）后只读打开执行
 * @param {string} file - 原库路径
 * @param {Function} fn - 接收 db 的回调
 * @param {object} options
 * @param {string} options.tmpDir - 临时副本父目录
 * @param {Function|null} options.openDb - 可注入的打开函数（测试用）
 * @returns {*}
 */
function runOnCopy(file, fn, { tmpDir, openDb }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 'usage-sqlite-'))
  try {
    const copyPath = path.join(workDir, path.basename(file))
    fs.copyFileSync(file, copyPath)
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${file}${suffix}`
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, `${copyPath}${suffix}`)
      }
    }

    let copyDb = null
    try {
      copyDb = openDb ? openDb(copyPath) : new DatabaseSync(copyPath, { readOnly: true })
      return fn(copyDb)
    } finally {
      closeQuietly(copyDb)
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

/**
 * 只读打开 SQLite 库并执行回调；失败且不是文件不存在时走临时副本重试。
 * 不执行写语句、不 VACUUM、不 checkpoint，绝不写原库。
 *
 * @param {string} file - SQLite 库文件路径
 * @param {(db: object) => *} fn - 接收只读 db 的回调
 * @param {{tmpDir?: string, openDb?: (file: string) => object}} [options]
 * @returns {*}
 */
function withReadOnlyDb(file, fn, options = {}) {
  const tmpDir = options.tmpDir || os.tmpdir()
  const openDb = typeof options.openDb === 'function' ? options.openDb : null

  // 文件不存在直接抛 ENOENT，不做复制
  if (!file || !fs.existsSync(file)) {
    throw createMissingFileError(file)
  }

  let db = null
  try {
    db = openDb ? openDb(file) : new DatabaseSync(file, { readOnly: true })
    const result = fn(db)
    closeQuietly(db)
    db = null
    return result
  } catch (firstError) {
    closeQuietly(db)
    db = null
    if (isMissingFileError(firstError)) {
      throw firstError
    }
    // 原库被锁/WAL 只读打不开/查询失败：复制到临时目录读副本
    return runOnCopy(file, fn, { tmpDir, openDb })
  }
}

/**
 * 判断一组库文件中是否有任一存在
 * @param {string[]} files
 * @returns {Promise<'present'|'missing'>}
 */
async function presenceOf(files) {
  const fsPromises = require('fs/promises')
  for (const file of files) {
    try {
      await fsPromises.stat(file)
      return 'present'
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
  }
  return 'missing'
}

module.exports = {
  withReadOnlyDb,
  presenceOf,
}