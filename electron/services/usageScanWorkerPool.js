/**
 * 几个扫描子进程分工
 *
 * 一个子进程里读文件是一份接一份的。第一次打开要读的主要是 Claude 和 Codex 的会话，
 * 和别的来源挤在一个子进程里就得排队，所以各用一个，其余来源共用一个。
 * 用到哪个才启动哪个。
 *
 * 找最早日要翻几千个文件的开头，一翻一两秒，期间那个子进程干不了别的：另开一个临时的，找完就收。
 *
 * @module electron/services/usageScanWorkerPool
 */
const { createUsageScanWorkerRunner } = require('./usageScanWorkerClient')

/** 每组一个子进程。CodePal 后台和 Crewdeck 的 claude 也要看 Claude 主目录，放一起就不用再读一遍 */
const OWN_WORKER_SOURCES = [['claude', 'codepal', 'crewdeck-claude'], ['codex']]

/**
 * @param {object} [options] - 同 createUsageScanWorkerRunner
 * @returns {(request: object) => Promise<Array<object>>} 扫描执行器（附带 earliest / releaseWindow / dispose）
 */
function createUsageScanWorkerPool(options = {}) {
  const shared = createUsageScanWorkerRunner(options)
  const own = new Map()
  const runners = [shared]
  for (const sources of OWN_WORKER_SOURCES) {
    const runner = createUsageScanWorkerRunner(options)
    runners.push(runner)
    for (const source of sources) own.set(source, runner)
  }

  const run = (request = {}) => (own.get(request.source) || shared)(request)
  run.releaseWindow = (windowKey) => {
    for (const runner of runners) runner.releaseWindow(windowKey)
  }

  let finder = null
  let finding = 0
  let disposed = false
  run.earliest = async (request) => {
    // 已经在退出：不再开新的，由共用的那个照「已退出」回绝
    if (disposed) return shared.earliest(request)
    finder ??= createUsageScanWorkerRunner(options)
    const current = finder
    finding += 1
    try {
      return await current.earliest(request)
    } finally {
      finding -= 1
      if (finding === 0) {
        finder = null
        await current.dispose()
      }
    }
  }
  run.dispose = async () => {
    disposed = true
    await Promise.all([...runners, finder].map((runner) => runner?.dispose()))
  }
  return run
}

module.exports = { createUsageScanWorkerPool }
