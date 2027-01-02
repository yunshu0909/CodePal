/**
 * 后台补以前的日子
 *
 * 从近到远，一次几天，和页面的请求排同一条队：页面要的日子随时能插到两小段中间，
 * 不用等整段历史补完。每补完一小段通知一次，订阅卡的往期就能一期一期出来。
 *
 * @module services/usageHistoryFill
 */
const { nextDay, previousDay } = require('./usageDates')

/** 一小段几天：一段约一秒，页面请求最多等这么久 */
const SLICE_DAYS = 7

/** 试过还是没补齐的日子，隔这么久才再试：页面收到通知就会再问，不能来回重扫停不下来 */
const RETRY_AFTER_MS = 240000

/**
 * @param {object} deps
 * @param {() => object} deps.openWindow - 开一个扫描窗口，整趟共用（目录只列一次）
 * @param {(window: object) => void} deps.closeWindow - 用完释放
 * @param {(start: string, end: string, window: object) => Promise<void>} deps.fillDays - 补 [start, end) 这几天
 * @param {() => void} deps.onSlice - 补完一小段
 * @param {() => void} deps.onDone - 要的都补完了
 * @param {(error: Error) => void} deps.onError - 补不下去（写不进盘等）
 * @param {() => number} deps.nowMs - 当前时间
 * @returns {(keys: string[]) => Promise<void>} 登记要补的日子；返回的 Promise 在这一趟补完或停下时结束
 */
function createHistoryFill({ openWindow, closeWindow, fillDays, onSlice, onDone, onError, nowMs }) {
  const wanted = new Set()
  const triedAt = new Map()
  let running = null

  /** 最近的那几天（日期连着的）；取出来就算试过 */
  function takeSlice() {
    const latest = [...wanted].sort().at(-1)
    let first = latest
    wanted.delete(latest)
    triedAt.set(latest, nowMs())
    for (let count = 1; count < SLICE_DAYS && wanted.has(previousDay(first)); count += 1) {
      first = previousDay(first)
      wanted.delete(first)
      triedAt.set(first, nowMs())
    }
    return { start: first, end: nextDay(latest) }
  }

  async function run() {
    const window = openWindow()
    try {
      while (wanted.size) {
        const { start, end } = takeSlice()
        await fillDays(start, end, window)
        onSlice()
      }
    } finally {
      closeWindow(window)
    }
  }

  function start() {
    running = run().then(
      () => {
        running = null
        // 收尾那一下又有人要：接着补
        if (wanted.size) return start()
        onDone()
      },
      (error) => {
        // 停在这里，剩下的等下次有人要再补
        running = null
        wanted.clear()
        triedAt.clear()
        onError(error)
      }
    )
    return running
  }

  return function want(keys) {
    for (const key of keys) {
      if (nowMs() - (triedAt.get(key) ?? -Infinity) >= RETRY_AFTER_MS) wanted.add(key)
    }
    if (running) return running
    return wanted.size ? start() : Promise.resolve()
  }
}

module.exports = { createHistoryFill }
