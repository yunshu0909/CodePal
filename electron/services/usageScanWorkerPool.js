/**
 * 几个扫描子进程分工
 *
 * 一个子进程里读文件是一份接一份的。第一次打开要读的主要是 Claude 和 Codex 的会话，
 * 和别的来源挤在一个子进程里就得排队，所以各用一个，其余来源共用一个。
 * 用到哪个才启动哪个。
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
  // 找最早日不急：都给共用的那个，不和大来源补数抢
  run.earliest = (request) => shared.earliest(request)
  run.releaseWindow = (windowKey) => {
    for (const runner of runners) runner.releaseWindow(windowKey)
  }
  run.dispose = async () => {
    await Promise.all(runners.map((runner) => runner.dispose()))
  }
  return run
}

module.exports = { createUsageScanWorkerPool }
