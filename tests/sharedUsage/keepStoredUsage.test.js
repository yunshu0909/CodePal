/* @vitest-environment node */
/**
 * 存下的用量只增不减：没封账的那天要重扫，日志这时可能已经清理掉了。
 * @module tests/sharedUsage/keepStoredUsage
 */
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createSharedUsageStatistics } = require('../../electron/services/sharedUsageStatistics')
const { collectDshUsageRecords } = require('../../electron/services/dshUsageRecords.mjs')

const DAY = '2026-11-30'
const LATE = '2026-11-30T15:58:00Z' // 北京 11-30 23:58
const NEXT = '2026-11-30T16:03:00Z' // 北京 12-01 00:03
const row = (messageId, input, time, extra = {}) => ({ timestamp: new Date(time), model: 'claude-opus-5', project: 'p', input, output: 0, cacheRead: 0, cacheCreate: 0, messageId, ...extra })
const A = row('a', 77, '2026-11-30T15:50:00Z')
const B = row('b', 5, '2026-11-30T15:51:00Z')

/** logs[来源] 是现在日志里有的；gone 里的来源连目录都没了 */
function setup(logs, { source = 'claude', entries = new Map(), ...extra } = {}) {
  let now = new Date(LATE)
  const gone = new Set()
  const broken = new Set()
  const deps = {
    storage: {
      read: async (key) => structuredClone(entries.get(key) || null),
      write: async (key, value) => { entries.set(key, structuredClone(value)) },
      list: async () => [...entries.keys()].filter((key) => key !== 'metadata'),
    },
    scanFn: vi.fn(async (id, start, end) => {
      if (broken.has(id)) throw Object.assign(new Error('读不了'), { code: 'EACCES' })
      if (h.later && start.toISOString() === '2026-11-30T16:00:00.000Z') h.later()
      return (logs[id] || []).filter((record) => record.timestamp >= start && record.timestamp < end)
    }),
    sourceStatusFn: async (id) => (gone.has(id) ? 'missing' : 'present'),
    earliestFn: async () => DAY,
    legacyReadFn: async () => null,
    nowFn: () => now,
    ...extra,
  }
  const service = createSharedUsageStatistics(deps)
  const inputs = (key = DAY) => entries.get(key).sources[source].records.map((record) => record.input).sort((a, b) => a - b)
  const h = { logs, service, make: () => createSharedUsageStatistics(deps), entries, gone, broken, inputs, partition: (key = DAY) => entries.get(key).sources[source], go: (time) => { now = new Date(time) } }
  return h
}

describe('跨零点封昨天时', () => {
  it.each([['接着开着', false], ['退出再打开', true]])('日志已经清理掉：昨天存下的数留着，照样封账（%s）', async (_, restart) => {
    const h = setup({ claude: [A] })
    await h.service.tick()
    expect(h.inputs()).toEqual([77])
    h.logs.claude = []
    h.go(NEXT)
    const service = restart ? h.make() : h.service
    await service.tick()
    expect(h.partition()).toMatchObject({ status: 'ready', complete: true, kept: 1 })
    expect(h.inputs()).toEqual([77])
    // 封好了就不再反复重扫
    expect(h.entries.get('metadata').openDays).toEqual(['2026-12-01'])
    expect((await service.getCalendar({ month: '2026-11' }))).toMatchObject({ total: 77, loading: false })
  })

  it('只清理了一部分，最后两分钟又用了一些：各算一遍，不多不少', async () => {
    const h = setup({ claude: [A, B] })
    await h.service.tick()
    h.logs.claude = [B, row('c', 9, '2026-11-30T15:59:00Z')]
    h.go(NEXT)
    await h.service.tick()
    expect(h.inputs()).toEqual([5, 9, 77])
    expect(h.partition()).toMatchObject({ complete: true, kept: 1 })
  })

  it('整个目录都没了：一样留着', async () => {
    const h = setup({ claude: [A] })
    await h.service.tick()
    h.gone.add('claude')
    h.go(NEXT)
    await h.service.tick()
    expect(h.partition()).toMatchObject({ status: 'ready', complete: true, kept: 1 })
    expect(h.inputs()).toEqual([77])
  })

  it('同一条消息后来写了更新的一版：只算新的那版，不当成丢了一条', async () => {
    const h = setup({ claude: [A, row('m', 40, '2026-11-30T15:57:59Z', { output: 1 })] })
    await h.service.tick()
    h.logs.claude = [A, row('m', 40, '2026-11-30T15:58:30Z', { output: 300 })]
    h.go(NEXT)
    await h.service.tick()
    expect(h.partition().records.map(({ input, output }) => [input, output])).toEqual([[77, 0], [40, 300]])
    expect(h.partition().kept).toBeUndefined()
  })

  it('没有消息编号的按时间认：同一刻两条、少了一条，只补那一条', async () => {
    const same = '2026-11-30T15:50:00Z'
    const h = setup({ codex: [row(undefined, 3, same), row(undefined, 4, same)] }, { source: 'codex' })
    await h.service.tick()
    h.logs.codex = [row(undefined, 3, same)]
    h.go(NEXT)
    await h.service.tick()
    expect(h.inputs()).toEqual([3, 4])
    expect(h.partition().kept).toBe(2)
  })

  it('封账那次读不出、后来又能读了，可日志已经少了：拿上次读成功的来补', async () => {
    const h = setup({ claude: [A, B] })
    await h.service.tick()
    h.broken.add('claude')
    h.go(NEXT)
    await h.service.tick()
    expect(h.partition()).toMatchObject({ status: 'failed' })
    h.broken.clear()
    h.logs.claude = [B]
    await h.service.getCalendar({ month: '2026-11', retryDate: DAY })
    expect(h.inputs()).toEqual([5, 77])
    expect(h.partition()).toMatchObject({ status: 'ready', complete: true, kept: 1 })
  })

  it('日志都在：和直接重扫一样；封账以后不留编号，文件不变大', async () => {
    const h = setup({ claude: [A, B] })
    await h.service.tick()
    h.go(NEXT)
    await h.service.tick()
    expect(h.partition()).toEqual({
      status: 'ready',
      complete: true,
      cutoff: '2026-11-30T16:00:00.000Z',
      records: [A, B].map(({ messageId, timestamp, ...rest }) => ({ timestamp: timestamp.toISOString(), ...rest })),
    })
  })
})

it('今天的五分钟刷新也一样：白天清理了日志，今天的数不会往回掉', async () => {
  const h = setup({ claude: [A] })
  h.go('2026-11-30T15:52:00Z')
  await h.service.tick()
  h.logs.claude = [B]
  h.go('2026-11-30T15:57:00Z')
  await h.service.tick()
  expect(h.inputs()).toEqual([5, 77])
  h.logs.claude = []
  h.go(LATE)
  await h.service.tick()
  expect(h.inputs()).toEqual([5, 77])
})

describe('看着像没了、其实没丢的，不能算两遍', () => {
  it('同一步先写中间数、过了零点才写最终数：算在新的一天，昨天不留中间数', async () => {
    const h = setup({ dsh: [A, row('s:1:2', 40, '2026-11-30T15:57:00Z')] }, { source: 'dsh' })
    await h.service.tick()
    expect(h.inputs()).toEqual([40, 77])
    h.logs.dsh = [A, row('s:1:2', 300, '2026-11-30T16:01:00Z')]
    h.go(NEXT)
    await h.service.tick()
    expect(h.inputs()).toEqual([77])
    expect(h.inputs('2026-12-01')).toEqual([300])
  })

  it('正查是不是挪到了零点以后，应用退出了：这天整个不存，下次再算', async () => {
    const h = setup({ dsh: [A, row('s:1:2', 40, '2026-11-30T15:57:00Z')] }, { source: 'dsh' })
    await h.service.tick()
    const before = structuredClone(h.entries.get(DAY))
    h.logs.dsh = [A]
    h.go(NEXT)
    h.later = () => { throw Object.assign(new Error('x'), { disposed: true }) }
    await h.service.tick()
    expect(h.entries.get(DAY)).toEqual(before)
  })

  it('工具当天换了目录，同一批记录改由另一家读到：只算一遍；原来目录里的照样留着', async () => {
    const logs = { claude: [A], crewdeck: [B] }
    const crewdeck = { status: async () => (h.gone.has('crewdeck-claude') ? 'missing' : 'present'), scan: async (start, end) => logs.crewdeck.filter((record) => record.timestamp >= start && record.timestamp < end), earliest: async () => null }
    const h = setup(logs, { extraSources: { 'crewdeck-claude': crewdeck } })
    await h.service.tick()
    // Claude 主目录改指到 Crewdeck 那边：主来源读到 B，补充来源当没有
    h.gone.add('crewdeck-claude')
    logs.claude = [B]
    h.go(NEXT)
    await h.make().tick()
    expect(h.inputs()).toEqual([5, 77])
    expect(h.entries.get(DAY).sources['crewdeck-claude']).toMatchObject({ status: 'missing', records: [] })
  })

  describe('Codex 记的是一个会话的累计数，前一份文件清掉以后，后一份会把前面的也算进来', () => {
    const codex = (session, input, time) => row(undefined, input, time, { model: 'gpt-6-astra', sessionKey: `codex:${session}` })
    const seal = async (before, after) => {
      const h = setup({ codex: before }, { source: 'codex' })
      await h.service.tick()
      h.logs.codex = after
      h.go(NEXT)
      await h.make().tick()
      return h
    }

    it('后一份以前见过：用存下的', async () => {
      const h = await seal([codex('s', 3, '2026-11-30T15:40:00Z'), codex('s', 4, '2026-11-30T15:50:00Z')], [codex('s', 7, '2026-11-30T15:50:00Z')])
      expect(h.inputs()).toEqual([3, 4])
    })

    it('后一份第一次见：里面已经含了前面的，不再加一遍', async () => {
      const h = await seal([codex('s', 30, '2026-11-30T15:50:00Z')], [codex('s', 70, '2026-11-30T15:59:00Z')])
      expect(h.inputs()).toEqual([70])
    })

    it('后一份过了零点才有：含在新的一天里，昨天不再留', async () => {
      const h = await seal([codex('s', 30, '2026-11-30T15:50:00Z')], [codex('s', 70, '2026-11-30T16:01:00Z')])
      expect(h.inputs()).toEqual([])
      expect(h.inputs('2026-12-01')).toEqual([70])
    })

    it('清掉的是另一个会话：留着，新的照加', async () => {
      const h = await seal([codex('a', 77, '2026-11-30T15:50:00Z'), codex('b', 5, '2026-11-30T15:51:00Z')], [codex('b', 5, '2026-11-30T15:51:00Z'), codex('c', 9, '2026-11-30T15:59:00Z')])
      expect(h.inputs()).toEqual([5, 9, 77])
    })
  })
})

it('整个目录都没了、又正好过零点：不去列已经没了的目录，留着存下的', async () => {
  const h = setup({ claude: [A] })
  await h.service.tick()
  h.gone.add('claude')
  h.later = () => { throw Object.assign(new Error('列不出'), { code: 'LOG_ENUMERATION_FAILED' }) }
  h.go(NEXT)
  await h.service.tick()
  expect(h.partition()).toMatchObject({ status: 'ready', complete: true, kept: 1 })
  expect(h.inputs()).toEqual([77])
})

describe('查是不是挪到了零点以后，没查成', () => {
  const moved = async (failure, times) => {
    const h = setup({ dsh: [A, row('s:1:2', 40, '2026-11-30T15:57:00Z')] }, { source: 'dsh' })
    await h.service.tick()
    const before = structuredClone(h.entries.get(DAY))
    h.logs.dsh = [A, row('s:1:2', 300, '2026-11-30T16:01:00Z')]
    h.go(NEXT)
    let left = times
    h.later = () => { if (left-- > 0) throw Object.assign(new Error('x'), failure) }
    await h.service.tick()
    return { h, before }
  }
  const settled = (h) => {
    expect(h.inputs()).toEqual([77])
    expect(h.partition().complete).toBe(true)
    expect(h.inputs('2026-12-01')).toEqual([300])
  }

  it('子进程没了一次：换个新的再查，同一步只算一遍', async () => {
    settled((await moved({ interrupted: true, code: 'USAGE_SCAN_WORKER_UNAVAILABLE' }, 1)).h)
  })

  it('换了还是没了：昨天存下的原样不动、不封账，下次接着算', async () => {
    const { h, before } = await moved({ interrupted: true, code: 'USAGE_SCAN_WORKER_UNAVAILABLE' }, 2)
    expect(h.entries.get(DAY)).toEqual(before)
    expect(h.entries.get('metadata').openDays).toContain(DAY)
    h.later = null
    h.go('2026-11-30T16:09:00Z')
    await h.make().tick()
    settled(h)
  })

  it('读不出：记成没读成、留着上次的，不当成查过了没有；能读了再对一次', async () => {
    const { h } = await moved({ code: 'EACCES' }, 1)
    expect(h.partition()).toMatchObject({ status: 'failed', reason: 'EACCES', complete: false, lastSuccess: { records: [{ input: 77 }, { input: 40 }] } })
    h.later = null
    await h.service.getCalendar({ month: '2026-11', retryDate: DAY })
    settled(h)
  })
})

describe('3.0.2 存的没有编号，升级那天认不出谁是谁：照 3.0.2 的老办法用新扫到的，绝不多算', () => {
  const upgraded = async (before, after, { source = 'claude', middle } = {}) => {
    const h = setup({ [source]: before }, { source })
    await h.service.tick()
    for (const record of h.partition().records) delete record.id
    const service = h.make()
    if (middle) {
      h.logs[source] = middle
      h.go('2026-11-30T15:58:30Z')
      await service.tick()
    }
    h.logs[source] = after
    h.go(NEXT)
    await service.tick()
    return [h.inputs(), h.inputs('2026-12-01')]
  }
  const codex = (session, input, time, project) => row(undefined, input, time, { model: 'gpt-6-astra', sessionKey: `codex:${session}`, project })

  it('什么都没清：一条不差', async () => {
    expect(await upgraded([A, B], [A, B, row('c', 9, '2026-11-30T15:59:00Z')])).toEqual([[5, 9, 77], []])
  })

  it.each([['当天', '2026-11-30T15:59:00Z', [[300], []]], ['过了零点', '2026-11-30T16:01:00Z', [[], [300]]]])('同一步隔了好几分钟才写最终数（%s）：只算最终数', async (_, time, expected) => {
    expect(await upgraded([row('s:1:2', 40, '2026-11-30T15:50:00Z')], [row('s:1:2', 300, time)], { source: 'dsh' })).toEqual(expected)
  })

  it('日志移走、封账前又原样放回来：只算一遍', async () => {
    expect(await upgraded([A], [A], { middle: [] })).toEqual([[77], []])
  })

  it('Codex 同一个会话换了项目接着用：累计数里已经含了前面的', async () => {
    expect(await upgraded([codex('s', 30, '2026-11-30T15:50:00Z', 'app')], [codex('s', 70, '2026-11-30T15:59:00Z', 'lib')], { source: 'codex' })).toEqual([[70], []])
  })

  it('代价：升级当天正好清掉过日志，清掉的那部分和 3.0.2 一样算不到', async () => {
    expect(await upgraded([A, B], [B])).toEqual([[5], []])
  })

  it('升级后刷新过一次就有编号了：再清掉日志，一条不丢', async () => {
    expect(await upgraded([A, B], [B], { middle: [A, B] })).toEqual([[5, 77], []])
  })
})

it('DeepSeek 同一步先写中间数、后写最终数：有编号认得出是同一步', () => {
  const step = (time, input) => JSON.stringify({ type: 'assistant/message', seq: 1, time: Date.parse(time), data: { turn: 1, step: 2, usage: { inputTokens: input, outputTokens: 0 }, message: { source: { model: 'deepseek-flash' } } } })
  const head = JSON.stringify({ type: 'session', id: 's1' })
  const read = (...lines) => collectDshUsageRecords([{ path: '/d/session-x/session.v3.jsonl.zstd', lines: [head, ...lines] }], new Date(0), new Date(NEXT))
  const [before] = read(step(LATE, 10))
  const after = read(step(LATE, 10), step('2026-11-30T15:59:00Z', 30))
  expect(after).toHaveLength(1)
  expect(after[0].input).toBe(30)
  expect(before.messageId).toBeTruthy()
  expect(after[0].messageId).toBe(before.messageId)
})
