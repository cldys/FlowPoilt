import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database } from './fixture.mjs'

async function setup(t, retrieval) {
  const { seedKnowledge, db, api, actors } = await lab(t, { retrieval })
  return {
    async add(title, body, cloud = false, visibility = 'public') {
      const doc = await seedKnowledge({ title, body, cloud, visibility })
      await database.indexNextDocument(db, retrieval)
      return doc.id
    },
    ask(question, id = null, previous = [], unavailable = false) {
      return database.answerKnowledge(
        db,
        actors.operator.id,
        false,
        question,
        retrieval,
        id,
        previous,
        unavailable,
      )
    },
  }
}

test('长段拆成多个索引块，出处仍按非空原文段计数', () => {
  const body = '标题\n\n' + '文'.repeat(479) + '🙂正文。\n  \n说明。'
  assert.deepEqual(database.paragraphNumbers(body), [1, 2, 2, 3])
})

test('指定活动后连续追问，同一文档中不串用其他活动的规则', async (t) => {
  const { add, ask } = await setup(t)
  const spring = '春季活动满 100 元赠送 20 元券。'
  const summer = '夏季活动满 200 元赠送 30 元券。'
  const id = await add(
    '全年促销',
    spring + '有效期为 7 天。每人限领一次。\n' + summer + '有效期为 30 天。',
  )
  await add('冬季活动', '赠送 10 元券。有效期为 60 天。每人限领三次。')
  const first = await ask('春季活动赠券金额是多少？')
  assert.deepEqual(
    first.map((c) => c.quote),
    [spring],
  )
  assert.equal(first[0].id, id)
  assert.deepEqual(
    (await ask('春季活动的优惠券面额是多少？')).map((c) => c.quote),
    [spring],
  )
  const next = await ask('那有效期呢？', null, first)
  assert.deepEqual(
    next.map((c) => c.quote),
    ['有效期为 7 天。'],
  )
  assert.deepEqual(
    (await ask('每人限领几次？', null, next)).map((c) => c.quote),
    ['每人限领一次。'],
  )
  assert.deepEqual(
    (await ask('夏季活动赠券金额是多少？', null, next)).map((c) => c.quote),
    [summer],
  )
  assert.deepEqual(await ask('新年活动赠券金额是多少？'), [])
  assert.deepEqual(await ask('会员生日奖励是什么？', null, next), [])
  assert.deepEqual(await ask('冬季活动赠券金额是多少？', id), [])
  assert.equal((await ask('优惠券有效期是多久？')).length, 3)
  assert.deepEqual(await ask('那有效期呢？', null, [], true), [])
})

test('活动名称只在段首出现时，追问不能引用同一文档中另一组条款', async (t) => {
  const { add, ask } = await setup(t)
  await add(
    '汇总',
    '春季活动赠送 20 元券。\n优惠券有效期为 7 天。\n夏季活动赠送 30 元券。\n优惠券有效期为 30 天。\n每人限领三次。',
  )
  const first = await ask('春季活动赠券金额是多少？')
  const next = await ask('那有效期呢？', null, first)
  assert.deepEqual(
    next.map((c) => c.quote),
    ['优惠券有效期为 7 天。'],
  )
  assert.deepEqual(await ask('每人限领几次？', null, next), [])
  assert.deepEqual(
    (await ask('夏季活动的有效期是多久？', null, next)).map((c) => c.quote),
    ['优惠券有效期为 30 天。'],
  )
})

test('通用问题可承接文档，明确的新问题重新检索，不能用无金额的赠送条款回答面额', async (t) => {
  const { add, ask } = await setup(t)
  await add('合规', '补签期限为七天。\n审核单位为运营部。')
  await add('续期', '续期要求为本人申请。审核单位为客服部。')
  await add('跨年活动', '跨年活动赠送积分。\n参与可获奖励。')
  await add('会员积分', '会员积分按实付金额每元积一分。\n积分每年年底清零。')
  await add('游客积分', '游客积分每月清零。')
  const first = await ask('补签期限是多少？')
  assert.deepEqual(
    first.map((c) => c.quote),
    ['补签期限为七天。'],
  )
  assert.deepEqual(
    (await ask('那审核单位呢？', null, first)).map((c) => c.quote),
    ['审核单位为运营部。'],
  )
  assert.deepEqual(
    (await ask('续期要求是什么？', null, first)).map((c) => c.quote),
    ['续期要求为本人申请。'],
  )
  assert.deepEqual(await ask('跨年活动赠券金额是多少？'), [])
  const points = await ask('会员积分如何计算？')
  assert.deepEqual(
    points.map((c) => c.quote),
    ['会员积分按实付金额每元积一分。'],
  )
  assert.deepEqual(
    (await ask('那什么时候清零？', null, points)).map((c) => c.quote),
    ['积分每年年底清零。'],
  )
})

test('按范围限制百炼调用，查询不带历史，本机、未授权内容不外发，远端失败不冒充无依据', async (t) => {
  const calls = []
  let fail = false
  const { add, ask } = await setup(t, {
    async embed(inputs, kind) {
      if (kind === 'query') calls.push(inputs)
      return inputs.map(() => JSON.stringify(Array(512).fill(1)))
    },
    async rank(query, docs) {
      calls.push([query, ...docs])
      if (fail) throw new database.RetrievalError()
      return docs.map((_, index) => ({ index, score: 0.9 }))
    },
  })
  const local = await add('本地', '本地赠送 50 元券。有效期为 9 天。')
  const hidden = await add('私有', '私有赠送 40 元券。', true, 'private')
  const cloud = await add('云端', '云端赠送 20 元券。', true)
  await add('另一个云端文档', '其他赠送 30 元券。', true)
  const previous = await ask('本地赠券金额是多少？', local)
  assert.equal(previous[0]?.quote, '本地赠送 50 元券。')
  assert.deepEqual(await ask('赠券金额是多少？', hidden), [])
  assert.deepEqual(calls, [])
  const query = '赠券金额是多少？'
  const results = await ask(query, cloud)
  assert.deepEqual(
    results.map((c) => c.quote),
    ['云端赠送 20 元券。'],
  )
  assert.deepEqual(calls, [[query], [query, '云端赠送 20 元券。']])
  calls.length = 0
  const next = await ask('那有效期呢？', null, previous)
  assert.equal(next[0]?.quote, '有效期为 9 天。')
  assert.deepEqual(calls, [])
  assert.equal((await ask(query)).length, 3)
  assert.doesNotMatch(JSON.stringify(calls), /本地|私有|50 元|40 元/)
  fail = true
  await assert.rejects(ask(query, cloud), database.RetrievalError)
})

test('同一份文档分段列出不同人群，追问只使用对应条款', async (t) => {
  const { add, ask } = await setup(t)
  await add(
    '分群促销',
    '会员实付满 100 元赠 20 元券。有效期为 7 天。\n新客实付满 50 元赠 10 元券。有效期为 3 天。',
  )
  const member = await ask('会员赠券金额是多少？')
  assert.deepEqual(
    member.map((c) => c.quote),
    ['会员实付满 100 元赠 20 元券。'],
  )
  assert.deepEqual(
    (await ask('那有效期呢？', null, member)).map((c) => c.quote),
    ['有效期为 7 天。'],
  )
})

test('带有期间的活动名称同样可以标明新条款的起点', async (t) => {
  const { add, ask } = await setup(t)
  await add(
    '全年',
    '春季活动赠送 20 元券。有效期为 7 天。\n夏季活动期间赠送 30 元券。有效期为 30 天。',
  )
  assert.deepEqual(
    (await ask('春季活动赠券金额是多少？')).map((c) => c.quote),
    ['春季活动赠送 20 元券。'],
  )
})

test('只有问题的常见问答文档不构成依据，继续查找真正的回答', async (t) => {
  const { add, ask } = await setup(t)
  const q = '会员补签期限是多少？'
  await add('常见问题', q)
  assert.deepEqual(await ask(q), [])
  await add('补签规定', q + '会员补签期限为 7 天。')
  assert.deepEqual(
    (await ask(q)).map((c) => c.quote),
    ['会员补签期限为 7 天。'],
  )
})

test('会员条款缺少有效期时不采用另一人群的唯一有效期', async (t) => {
  const { add, ask } = await setup(t)
  for (const separator of ['', '\n']) {
    const id = await add(
      '分群促销',
      '会员实付满 100 元赠 20 元券。\n新客实付满 50 元赠 10 元券。' +
        separator +
        '有效期为 3 天。',
    )
    const member = await ask('会员赠券金额是多少？', id)
    assert.equal(member[0].quote, '会员实付满 100 元赠 20 元券。')
    assert.deepEqual(await ask('那有效期呢？', id, member), [])
    const newcomer = await ask('新客赠券金额是多少？', id)
    assert.deepEqual(
      (await ask('那有效期呢？', id, newcomer)).map((c) => c.quote),
      ['有效期为 3 天。'],
    )
  }
})
