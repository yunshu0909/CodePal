/**
 * 用量日志快读：先在原始字节里看一眼，只有可能是用量的行才解析
 *
 * 会话日志里绝大多数字节是对话正文和工具输出，和用量无关。逐行 JSON.parse 要把它们全解析一遍，
 * 十几 GB 记录第一次打开就得等一两分钟。这里按 LF 切行（找换行用原生 indexOf），再分三种：
 * - 能确定不是用量的行：直接跳过；
 * - 可能是用量的行：整行解析，和老读法同一套取法；
 * - 拿不准的（开头和认识的写法对不上、可能用 \u 转义拼出键名）：也整行解析。
 * 快在「跳过」，不快在「猜」：取出来的逐条和逐行解析一样（tests/sharedUsage/usageLineReader.test.js 拿老读法当对照）。
 *
 * 文件是同步读的（原因见 scanFs）：只在扫描子进程里用。
 *
 * @module electron/usageLineReader
 */
const fs = require('fs')

const LF = 10
const ESCAPE = Buffer.from('\\u00')
/** 一次读多少；一行比它长就把缓冲翻倍再读 */
const CHUNK_BYTES = 4 << 20
/** 看开头够认出类型就行 */
const HEAD_BYTES = 256
/** Codex 每行开头的固定写法：{"timestamp":"…","type":"…","payload":{"type":"…" */
const CODEX_HEAD = /^\{"timestamp":"[^"\\]*","type":"([A-Za-z0-9_/.-]+)"(?:,"payload":\{"type":"([A-Za-z0-9_/.-]+)")?/

/** 读文件的缓冲，一份读完才读下一份，可以一直用同一块 */
let chunk = null

/**
 * 按 LF 逐行给出原始字节；跨块的行会拼整再给，最后没有换行的一行也给
 * @param {string} filePath - 文件
 * @param {(buffer: Buffer, start: number, end: number) => void} onLine - [start, end) 不含换行；回调返回后缓冲会被复用
 * @returns {Promise<void>}
 */
async function forEachLine(filePath, onLine) {
  const handle = fs.openSync(filePath, 'r')
  try {
    let buffer = (chunk ||= Buffer.allocUnsafe(CHUNK_BYTES))
    let kept = 0
    for (;;) {
      if (kept === buffer.length) {
        const bigger = Buffer.allocUnsafe(buffer.length * 2)
        buffer.copy(bigger, 0, 0, kept)
        buffer = bigger
      }
      const bytesRead = fs.readSync(handle, buffer, kept, buffer.length - kept, null)
      if (bytesRead === 0) break
      const filled = kept + bytesRead
      kept = linesIn(buffer, filled, kept, onLine)
      if (kept < filled) buffer.copyWithin(0, kept, filled)
      kept = filled - kept
    }
    if (kept > 0) onLine(buffer, 0, kept)
  } finally {
    fs.closeSync(handle)
  }
}

/**
 * 把缓冲里的整行都交出去
 * @param {Buffer} buffer - 缓冲
 * @param {number} filled - 有效字节数
 * @param {number} searchFrom - 从哪开始找换行（前面那段上一轮已经找过）
 * @param {Function} onLine - 同 forEachLine
 * @returns {number} 最后一个换行之后的位置
 */
function linesIn(buffer, filled, searchFrom, onLine) {
  let start = 0
  let end = buffer.indexOf(LF, searchFrom)
  while (end !== -1 && end < filled) {
    onLine(buffer, start, end)
    start = end + 1
    end = buffer.indexOf(LF, start)
  }
  return start
}

/**
 * 这一行里有没有可能用 \u 转义拼出键名（\u0040～\u007f 里有字母）；有就不能靠字样判断
 * @param {Buffer} line - 这一行
 * @returns {boolean} 宁可多解析一行，不漏
 */
function mayEscapeLetters(line) {
  for (let at = line.indexOf(ESCAPE); at !== -1; at = line.indexOf(ESCAPE, at + ESCAPE.length)) {
    const digit = line[at + ESCAPE.length]
    if (digit >= 0x34 && digit <= 0x37) return true
  }
  return false
}

/** @param {Buffer} buffer @param {number} start @param {number} end @returns {boolean} 整行是不是空白（和 String.trim 同一个判法） */
function isBlank(buffer, start, end) {
  if (start >= end) return true
  const first = buffer[start]
  if (first > 0x20 && first < 0x80) return false
  return buffer.toString('utf8', start, end).trim() === ''
}

/**
 * 逐行给出「可能含某个键」的行，其余只报行号
 * @param {string} filePath - 文件
 * @param {Buffer} key - 带引号的键名，如 "usage"；正文里的同名文字前后是 \"，对不上
 * @param {(text: string, index: number) => void} onCandidate - 要解析的行和它是第几个非空行
 * @returns {Promise<number>} 非空行总数
 */
async function forEachLineWithKey(filePath, key, onCandidate) {
  let count = 0
  await forEachLine(filePath, (buffer, start, end) => {
    if (isBlank(buffer, start, end)) return
    const index = count
    count += 1
    const line = buffer.subarray(start, end)
    if (line.indexOf(key) === -1 && !mayEscapeLetters(line)) return
    onCandidate(line.toString('utf8'), index)
  })
  return count
}

/**
 * 只解析 Codex 里可能是计量事件的行
 * @param {string} filePath - 文件
 * @param {(text: string) => void} onCandidate - 要解析的行
 * @returns {Promise<void>}
 */
async function forEachCodexCandidate(filePath, onCandidate) {
  await forEachLine(filePath, (buffer, start, end) => {
    const head = CODEX_HEAD.exec(buffer.latin1Slice(start, Math.min(end, start + HEAD_BYTES)))
    if (head) {
      const [, type, payloadType] = head
      const metering = type === 'turn_context' || type === 'session_meta'
        || (type === 'event_msg' && (payloadType === undefined || payloadType === 'token_count'))
      if (!metering) return
    }
    // 老读法用 readline，单独的 CR、U+2028、U+2029 也算换行：照样拆开再给，取到的才逐条一样
    for (const text of buffer.toString('utf8', start, end).split(/[\r\u2028\u2029]/)) if (text) onCandidate(text)
  })
}

module.exports = { forEachLine, forEachLineWithKey, forEachCodexCandidate, mayEscapeLetters }
