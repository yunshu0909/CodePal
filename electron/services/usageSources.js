/**
 * 3.0.0 新增的用量来源（Harness）适配层：agy、ZCode、Kimi Code、MiniMax Code。
 * - 每个来源给共享统计提供同一组方法：status / scan / earliest。
 * - 这些来源在旧版缓存里不存在，共享统计把它们当「补充来源」：旧日缺了就只补扫它们，不重扫旧来源。
 * @module services/usageSources
 */
const os = require('node:os')
const { agyStatus, scanAgyLogs, findEarliestAgyDate } = require('./usageLogScan/agy')
const { zcodeStatus, scanZcodeLogs, findEarliestZcodeDate } = require('./usageLogScan/zcode')
const { kimiStatus, scanKimiLogs, findEarliestKimiDate } = require('./usageLogScan/kimi')
const { minimaxStatus, scanMinimaxLogs, findEarliestMinimaxDate } = require('./usageLogScan/minimax')
const {
  crewdeckDshStatus,
  scanCrewdeckDshLogs,
  findEarliestCrewdeckDshDate,
  crewdeckClaudeStatus,
  scanCrewdeckClaudeLogs,
  findEarliestCrewdeckClaudeDate,
} = require('./usageLogScan/crewdeck')
const { effectiveEnv } = require('../platform/toolPaths')

/** 新来源 id，顺序即界面上的默认顺序 */
const EXTRA_SOURCE_IDS = ['agy', 'zcode', 'kimi', 'minimax', 'crewdeck-dsh', 'crewdeck-claude']

/** @param {{homeDir?: string, env?: object, platform?: string}} [options] @returns {Record<string, {status: Function, scan: Function, earliest: Function}>} */
function createExtraSourceAdapters({ homeDir = os.homedir(), env, platform } = {}) {
  const deps = { homeDir, env: effectiveEnv({ homeDir, env }), platform }
  const make = (status, scan, earliest) => ({
    status: () => status(deps),
    scan: (start, end, options = {}) => scan(start, end, {
      ...deps,
      strictScan: options.strictScan === true,
      ...(options.windowContext ? { windowContext: options.windowContext } : {}),
    }),
    earliest: () => earliest({ ...deps, strictScan: true }),
  })
  return {
    agy: make(agyStatus, scanAgyLogs, findEarliestAgyDate),
    zcode: make(zcodeStatus, scanZcodeLogs, findEarliestZcodeDate),
    kimi: make(kimiStatus, scanKimiLogs, findEarliestKimiDate),
    minimax: make(minimaxStatus, scanMinimaxLogs, findEarliestMinimaxDate),
    'crewdeck-dsh': {
      status: () => crewdeckDshStatus(deps),
      scan: (start, end, options = {}) => scanCrewdeckDshLogs(start, end, {
        ...deps,
        strictScan: options.strictScan === true,
        ...(options.windowContext ? { windowContext: options.windowContext } : {}),
      }),
      earliest: () => findEarliestCrewdeckDshDate({ ...deps, strictScan: true }),
    },
    'crewdeck-claude': {
      status: () => crewdeckClaudeStatus(deps),
      scan: (start, end, options = {}) => scanCrewdeckClaudeLogs(start, end, {
        ...deps,
        strictScan: options.strictScan === true,
        ...(options.windowContext ? { windowContext: options.windowContext } : {}),
      }),
      earliest: () => findEarliestCrewdeckClaudeDate({ ...deps, strictScan: true }),
    },
  }
}

module.exports = { EXTRA_SOURCE_IDS, createExtraSourceAdapters }
