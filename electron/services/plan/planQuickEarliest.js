/**
 * 「这张卡最早用到哪天」：页面先用知道的，不等它翻完
 *
 * 第一次要翻几千个文件、扫完全部历史才知道。它只影响「记录从某天起」这句提示和补几期估算，
 * 不能让本期倍数等着：最多等一小会儿，等不到先给上次知道的，后台接着算，同一张卡同时只算一份。
 *
 * @module services/plan/planQuickEarliest
 */

/**
 * @param {(planId: string) => Promise<string|null|undefined>} earliestFn - 真正去算；undefined 表示历史还没算完、现在说不准
 * @param {object} [options]
 * @param {number} [options.waitMs] - 最多等多久
 * @param {(planId: string) => void} [options.onLate] - 先给了旧的、后来有了结果（不一样、没有或找不成）：叫页面重读
 * @returns {(planId: string) => Promise<string|null>} 附带 searching(planId)：这张卡还一遍都没找完
 */
function createQuickEarliest(earliestFn, { waitMs = 150, onLate = () => {} } = {}) {
  const known = new Map()
  const failed = new Set()
  const running = new Map()
  const lastKnown = (planId) => known.get(planId) ?? null
  const searching = (planId) => !known.has(planId) && !failed.has(planId)

  async function find(planId, job) {
    const before = { day: lastKnown(planId), searching: searching(planId) }
    try {
      const day = await earliestFn(planId)
      if (day !== undefined) known.set(planId, day)
      return lastKnown(planId)
    } catch (error) {
      failed.add(planId)
      throw error
    } finally {
      if (job.answeredEarly && (lastKnown(planId) !== before.day || searching(planId) !== before.searching)) onLate(planId)
    }
  }

  function start(planId) {
    const job = { answeredEarly: false, result: null }
    running.set(planId, job)
    job.result = find(planId, job).finally(() => running.delete(planId))
    // 没人等到最后也不能变成没人管的报错；还在等的人照样会收到它
    job.result.catch(() => {})
    return job
  }

  const quick = async (planId) => {
    const job = running.get(planId) || start(planId)
    let timer
    const givingUp = new Promise((resolve) => {
      timer = setTimeout(() => {
        job.answeredEarly = true
        resolve(lastKnown(planId))
      }, waitMs)
    })
    try {
      return await Promise.race([job.result, givingUp])
    } finally {
      clearTimeout(timer)
    }
  }
  quick.searching = searching
  return quick
}

module.exports = { createQuickEarliest }
