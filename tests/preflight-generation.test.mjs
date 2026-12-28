import assert from 'node:assert/strict'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import sim from '../packages/simulation-engine/dist/index.js'

const reward = c.rewardBrief
const welcome =
  '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。'
const levels =
  '非会员不发券。LV5 及以上会员发 100 元券，LV3 至 LV4 发 50 元券，其他会员发 10 元券。每人只发一张。'
const recall = '超过 30 天未登录才发送模拟提醒。7 天后重查登录状态，判断是否召回成功。'
const bundle =
  '手动发放一张 20 元优惠券，每人活动期间限领一次。仅在发券成功后，给同一用户赠送 100 积分，再发送一条模拟短信。'

function plan(brief = reward, key = 'reward', changes = {}) {
  const definition = c.template(key).definition
  const { count, angles, question } = c.recommendScenes(brief, definition)
  assert.equal(question, undefined)
  const request = { count, angles, focus: '', mode: 'new', ...changes }
  return { request, definition, ...c.generateScenes(brief, definition, request) }
}

async function differences(definition, scenes) {
  const issues = []
  for (const scene of scenes) {
    const { initialState, events, expected } = c.rehearsalScene.parse(scene).sample
    const run = sim.newSimulation(definition, { initialState, events })
    await sim.advanceSimulation(run, { mode: 'all' })
    for (const row of sim.assess(run.state, events, expected)) {
      if (row.differences.length) issues.push([scene.name, row.differences[0].message])
    }
  }
  return issues
}

test('满额礼推荐六个独立场景、八笔事件，错版只暴露恰好满额和跨日复购', async () => {
  const { definition, scenes, request, missing } = plan()
  assert.equal(request.count, 6)
  assert.equal(scenes.length, 6)
  assert.deepEqual(missing, [])
  assert.equal(scenes.flatMap((s) => s.sample.events).length, 8)
  assert.deepEqual(await differences(definition, scenes), [])
  definition.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
  definition.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  const wrong = c.generateScenes(reward, definition, request)
  assert.deepEqual(wrong.scenes, scenes)
  const issues = await differences(definition, scenes)
  assert.equal(issues.length, 2)
  assert.ok(issues.some(([name, issue]) => /恰好/.test(name) && /漏发/.test(issue)))
  assert.ok(issues.some(([name, issue]) => /次日|跨日/.test(name) && /多发/.test(issue)))
  const { sample } = scenes.find((s) => s.angles.includes('库存不足'))
  assert.equal(sample.initialState.openingStock, 1)
  assert.equal(new Set(sample.events.map((e) => e.userId)).size, 2)
})

test('原文 150 与画布 100 各有边界，独立预期只认原文，检查重点不改变答案', () => {
  const rule = reward.replace('100 元', '150 元')
  const { scenes } = plan(rule, 'reward', { angles: ['金额边界'], count: 10 })
  const amounts = new Map(
    scenes.map(({ sample: s }) => [s.events[0].paidAmountFen, s.expected[0].couponsFen]),
  )
  for (const n of [9999, 10000, 10001, 14999, 15000, 15001])
    assert.deepEqual(amounts.get(n), n >= 15000 ? [2000] : [])
  const focused = plan(rule, 'reward', { count: 1, focus: '同一会员次日再买，想改每天一次' })
  assert.equal(focused.scenes[0].sample.expected.length, 2)
  assert.deepEqual(
    focused.scenes[0].sample.expected.map((x) => x.couponsFen),
    [[2000], []],
  )
  const daily = plan('会员单笔实付满150.01元赠送30.09元券，每天每人限领一次。', 'reward', {
    count: 1,
    focus: '第二天再买',
  })
  assert.deepEqual(
    daily.scenes[0].sample.expected.map((x) => x.couponsFen),
    [[3009], [3009]],
  )
})

test('先展示检查缺口，按数量选择，不能凑满 10 或 20 项', () => {
  const { request, definition } = plan()
  for (const count of [1, 5, 10, 20]) {
    const input = { ...request, count }
    const result = c.generateScenes(reward, definition, input)
    assert.equal(result.scenes.length, Math.min(count, 7))
    assert.deepEqual(result.missing, c.previewSceneGaps(reward, definition, input))
    if (count === 1) assert.ok(result.missing.length)
    if (count === 10) assert.match(result.notice, /7.*3.*未生成/)
  }
  for (const count of [-1, 0, 1.1, 21]) {
    assert.throws(() => c.generateScenes(reward, definition, { ...request, count }), /1.*20/)
    assert.equal(
      c.aiInput.safeParse({
        source: 'preflight',
        instruction: reward,
        revision: 1,
        document: c.template('reward'),
        rehearsal: { ...request, count },
      }).success,
      false,
    )
  }
  assert.equal(c.recommendScenes(reward, definition, ['跨日限领']).angles[0], '重复领取')
  for (const [brief, graph] of [
    ['', definition],
    [reward + '只限上海用户。', definition],
    [reward, c.template('welcome').definition],
  ]) {
    const result = c.recommendScenes(brief, graph)
    assert.ok(result.question)
    assert.ok(result.angles.length)
    assert.throws(() => c.generateScenes(brief, graph, request))
  }
})

test('到期前后 1 秒和同刻支付、重复支付、未支付均按原文要求核对动作时刻', async () => {
  const { scenes, definition } = plan(welcome, 'welcome')
  assert.deepEqual(await differences(definition, scenes), [])
  const payments = scenes.flatMap((s) =>
    s.sample.events
      .filter((e) => e.type === 'order.paid')
      .map(
        (e) => (Date.parse(e.occurredAt) - Date.parse(s.sample.initialState.startAt)) / 1000,
      ),
  )
  for (const seconds of [259199, 259200, 259201]) assert.ok(payments.includes(seconds))
  const unpaid = scenes.find((s) => s.sample.events.length === 1)
  assert.ok(unpaid)
  definition.nodes.find((n) => n.type === 'delay').config.duration = 60
  const issues = await differences(definition, [unpaid])
  assert.match(issues[0][1], /提前 12 小时/)
})

test('从独立规则准备分层、召回和组合，保留非会员、回访状态、动作顺序和库存不足', async () => {
  for (const [brief, key] of [
    [levels, 'levels'],
    [recall, 'recall'],
    [bundle, 'bundle'],
  ]) {
    const { definition, scenes } = plan(brief, key)
    assert.deepEqual(await differences(definition, scenes), [])
    const expectations = scenes.flatMap((s) => s.sample.expected)
    if (key === 'levels') {
      assert.deepEqual(
        expectations.map((e) => e.couponsFen),
        [[], [1000], [5000], [5000], [10000]],
      )
      const changed = plan(brief.replace('100 元', '120 元'), key)
      assert.deepEqual(changed.scenes.at(-1).sample.expected[0].couponsFen, [12000])
    } else if (key === 'recall') {
      assert.deepEqual(
        expectations.map((e) => e.reason),
        ['无需召回', '召回成功', '未召回'],
      )
      assert.equal(scenes.flatMap((s) => s.sample.events).length, 4)
    } else {
      assert.deepEqual(
        expectations[0].actions.map((x) => x.kind),
        ['coupon', 'points', 'sms'],
      )
      assert.ok(expectations.some((e) => !e.couponsFen.length && !e.points && !e.sms))
    }
  }
})

test('补充忽略同义改写和虚构编号，重做保留稳定 ID，不覆盖人工调整、不超 50 项', () => {
  const { definition, scenes, request } = plan()
  const original = structuredClone(scenes)
  scenes[0].name = '人工调整'
  const copy = structuredClone(scenes[0])
  copy.id = 'new'
  copy.name = '不同说法'
  copy.purpose = '同一个判断'
  copy.sample.initialState.users[0].userId = 'other'
  Object.assign(copy.sample.events[0], { userId: 'other', eventId: 'new', orderId: 'order' })
  Object.assign(copy.sample.expected[0], { userId: 'other', eventId: 'new', orderId: 'order' })
  const append = { ...request, count: 1, mode: 'append' }
  assert.equal(c.mergeScenes([copy], append, scenes).scenes.length, 0)
  const extra = c.generateScenes(reward, definition, append, scenes)
  assert.equal(extra.scenes.length, 1)
  assert.match(extra.scenes[0].name, /同日/)
  const replacement = c.mergeScenes(
    extra.scenes,
    { ...append, mode: 'replace' },
    scenes,
    scenes[0].id,
  )
  assert.equal(replacement.scenes[0].id, scenes[0].id)
  assert.throws(() =>
    c.mergeScenes(extra.scenes, { ...append, mode: 'replace' }, scenes, 'missing'),
  )
  assert.throws(() => c.mergeScenes(extra.scenes, append, Array(50).fill(scenes[0])), /50/)
  assert.equal(scenes[0].name, '人工调整')
  assert.deepEqual(scenes.slice(1), original.slice(1))
})

test('数量紧张时优先点名风险和原文临界点，推荐角度传递检查方向', () => {
  const definition = c.template('reward').definition
  const { angles } = c.recommendScenes(reward, definition, ['跨日限领'])
  const request = { count: 1, angles, focus: '', mode: 'new' }
  assert.deepEqual(
    c.generateScenes(reward, definition, request).scenes.map((s) => s.name),
    ['次日复购'],
  )
  const short = plan(reward, 'reward', { count: 5 })
  assert.ok(short.scenes.some((s) => s.name === '恰好满额'))
  assert.ok(short.scenes.some((s) => s.name === '次日复购'))
  const focus = plan(welcome, 'welcome', { count: 1, focus: '到期后 1 秒支付' })
  assert.equal(focus.scenes[0].name, '到期后一秒支付')
})

test('手工触发原文换成支付画布时要求核对，不把未明确的条件默认为达标', () => {
  for (const brief of [levels, recall, bundle]) {
    const recommendation = c.recommendScenes(brief, c.template('reward').definition)
    assert.match(recommendation.question, /触发/)
    assert.ok(recommendation.incompatible)
  }
})

test('画布有多条不同门槛时，推荐单批最多 20 个，可查剩余数量并继续补充', () => {
  const definition = c.template('reward').definition
  const rules = definition.nodes.find((n) => n.type === 'condition').config.when.rules
  for (let i = 1; i <= 6; i++)
    rules.push({ field: 'paid.paidAmountFen', operator: 'gte', value: 10000 + 100 * i })
  const { angles, count, remaining } = c.recommendScenes(reward, definition)
  assert.equal(count, 20)
  assert.equal(remaining, 4)
  const input = { angles, count, mode: 'new', focus: '' }
  const first = c.generateScenes(reward, definition, input)
  const next = c.generateScenes(
    reward,
    definition,
    { ...input, count: remaining, mode: 'append' },
    first.scenes,
  )
  assert.equal(first.scenes.length, 20)
  assert.equal(next.scenes.length, 4)
  assert.equal(new Set([...first.scenes, ...next.scenes].map((s) => s.id)).size, 24)
})

test('追加只剩同日复购时，明确说明指定的跨日方向没有新增，反向亦然', () => {
  const { scenes, definition } = plan()
  const request = {
    mode: 'append',
    angles: ['重复领取'],
    count: 1,
    focus: '同一个会员第二天再次达标能否领券？',
  }
  const next = c.generateScenes(reward, definition, request, scenes)
  assert.deepEqual(next.missing, ['跨日复购'])
  assert.match(next.notice, /跨日复购.*未新增/)
  const same = { ...request, focus: '同一天的第二次领券' }
  const first = c.generateScenes(reward, definition, same, [])
  assert.equal(first.scenes[0].name, '同日复购')
  assert.deepEqual(first.missing, [])
  const again = c.generateScenes(reward, definition, same, first.scenes)
  assert.deepEqual(again.missing, ['同日复购'])
  assert.match(again.notice, /同日复购.*未新增/)
})

test('满额礼新增等级判断后补充 LV2/3/4，预期按原文保留全部会员资格', async () => {
  const { scenes, definition } = plan()
  const graph = structuredClone(definition)
  graph.nodes
    .find((n) => n.type === 'condition')
    .config.when.rules.push({ field: 'user.level', operator: 'gte', value: 3 })
  assert.deepEqual(c.validateGraph(graph), [])
  const recommendation = c.recommendScenes(reward, graph, ['等级边界'])
  assert.equal(recommendation.angles[0], '等级边界')
  assert.equal(recommendation.count, 9)
  const request = { mode: 'append', angles: ['等级边界'], count: 3, focus: '等级' }
  const added = c.generateScenes(reward, graph, request, scenes)
  assert.equal(added.scenes.length, 3)
  assert.deepEqual(added.missing, [])
  assert.deepEqual(
    added.scenes.map((s) => s.sample.initialState.users[0].level),
    [2, 3, 4],
  )
  for (const { sample } of added.scenes) {
    assert.ok(sample.initialState.users[0].isMember)
    assert.ok(sample.events[0].paidAmountFen >= 10000)
    assert.deepEqual(sample.expected[0].couponsFen, [2000])
  }
  assert.deepEqual(await differences(definition, added.scenes), [])
  const failures = await differences(graph, added.scenes)
  assert.equal(failures.length, 1)
  assert.match(failures[0][0], /LV2/)
})
