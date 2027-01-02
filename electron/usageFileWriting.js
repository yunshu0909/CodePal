/**
 * 这份记录是不是还在写
 *
 * 过去的日子算完就封账，以后不再读。正赶上记录还在同步、恢复、补写，就会把没写进来的当成没有。
 * 两种迹象算还在写：从列目录到读完它又变了；最后一条只写了一半。
 * 十分钟没人再动就当写完：只写了一半的是写它的程序中途没了，剩下的不会再来。
 *
 * @module electron/usageFileWriting
 */
const fs = require('fs')

const QUIET_MS = 600000
/** 看末尾这么多：够找到最后一条完整的时间 */
const TAIL_BYTES = 1 << 20
const TIME = /"(?:timestamp|created_at)":"([^"\\]+)"/g

/** @param {string} filePath @param {number} size @returns {string} 文件末尾一段 */
function tailOf(filePath, size) {
  const length = Math.min(size, TAIL_BYTES)
  const buffer = Buffer.allocUnsafe(length)
  const handle = fs.openSync(filePath, 'r')
  try {
    return buffer.toString('utf8', 0, fs.readSync(handle, buffer, 0, length, size - length))
  } finally {
    fs.closeSync(handle)
  }
}

/**
 * 看一份 JSONL 的末尾
 * @param {string} filePath - 文件
 * @param {number} size - 大小
 * @returns {{cut: boolean, until: number}} cut：最后一条只写了一半（写全了、只差换行的不算）；until：已经写到哪个时刻
 */
function jsonlEnd(filePath, size) {
  const text = tailOf(filePath, size)
  const last = text.slice(text.lastIndexOf('\n') + 1)
  let cut = false
  if (last.trim()) {
    try { JSON.parse(last) } catch { cut = true }
  }
  const time = Date.parse([...text.matchAll(TIME)].at(-1)?.[1])
  return { cut, until: Number.isNaN(time) ? -Infinity : time }
}

/**
 * 读完一份文件以后问：它是不是还在写
 * @param {{path: string, mtimeMs: number, size: number}} file - 列目录时看到的样子
 * @param {(filePath: string, size: number) => {cut: boolean, until: number}} [endOf] - 怎么看末尾，默认按 JSONL
 * @returns {number|null|undefined} 还在写：已经写到哪个时刻，之后的都可能还没写进来（看不出为 -Infinity）；
 *   写完了：null；看着写完了、可十分钟内动过，下次用到还要再看一眼：undefined
 */
function writtenUntil(file, endOf = jsonlEnd) {
  try {
    const now = fs.statSync(file.path)
    const changed = now.mtimeMs !== file.mtimeMs || now.size !== file.size
    // 同步程序会把修改时间改回原来的，所以也看这份文件在本机上最后一次变动的时间
    if (!changed && Math.abs(Date.now() - Math.max(now.mtimeMs, now.ctimeMs)) > QUIET_MS) return null
    // 只认列目录时那么长的一段：后来写进来的没读到，拿它的时间会以为前面的都到齐了
    const { cut, until } = endOf(file.path, file.size)
    return changed || cut ? until : undefined
  } catch {
    // 读完以后被清理了：不会再写，读到的就是全部
    return null
  }
}

module.exports = { writtenUntil }
