import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lab, database } from './fixture.mjs'

async function setup(t) {
  const { actors, db, seedKnowledge } = await lab(t)
  const owner = actors.operator.id
  const sent = []
  const calls = []
  const stages = []
  const controller = new AbortController()
  const options = {
    signal: controller.signal,
    onCall: (c) => calls.push(c),
    stage: (s) => stages.push(s),
  }
  const call = (kind) => ({
    kind,
    id: randomUUID(),
    model: 'fixture',
    status: 'completed',
    elapsedMs: 12,
    tokens: 15,
  })
  // Give the lexical and history fixtures vectors orthogonal to the query.
  const provider = {
    async embed(inputs, kind, log, signal) {
      if (kind === 'query') {
        assert.equal(signal, controller.signal)
        sent.push(inputs)
        await log(call(kind))
        await this.duringQuery?.()
      }
      return inputs.map((p) => {
        const v = Array(512).fill(0)
        v[kind === 'index' && /手册|上轮/.test(p) ? 1 : 0] = 1
        return JSON.stringify(v)
      })
    },
    async rank(question, documents, log, signal) {
      assert.equal(signal, controller.signal)
      sent.push([question, ...documents])
      await log(call('rerank'))
      await this.duringRank?.()
      return documents
        .map((p, index) => ({ index, score: p.includes('重点') ? 0.91 : 0.1 }))
        .sort((a, b) => b.score - a.score)
    },
  }
  return {
    owner,
    db,
    sent,
    calls,
    stages,
    provider,
    controller,
    async add(title, body, cloud = true, visibility = 'public') {
      const doc = await seedKnowledge({ title, body, cloud, visibility })
      await database.indexNextDocument(db, provider)
      return doc.id
    },
    ask(question, documentId = null, anchors = []) {
      return database.knowledgeEvidence(db, owner, false, question, provider, documentId, {
        ...options,
        anchors,
      })
    },
  }
}

test('语义前 40 与词项前 20 合并，按重排顺序保留主段和有限的邻段', async (t) => {
  const { ask, add, sent, calls, db, stages, owner } = await setup(t)
  const rows = Array.from({ length: 42 }, (_, i) => '资料' + i + '甲'.repeat(455))
  const matches = Array.from(
    { length: 22 },
    (_, i) => '手册' + i + (i === 19 ? '重点' : '') + '乙'.repeat(455),
  )
  await add('导入文档/长文.md', rows.concat(matches).join('\n'))
  const result = await ask('手册')
  assert.equal(result.evidence[0].title, '长文.md')
  assert.equal(result.vector, 40)
  assert.equal(result.lexical, 20)
  assert.equal(result.unique, 60)
  assert.equal(sent[1].length, 61)
  assert.equal(result.evidence[0].passage, matches[19])
  assert.equal(result.evidence[0].ordinal, 62)
  assert.equal(result.evidence[0].rerankScore, 0.91)
  assert.equal(result.evidence.filter((c) => c.rerankScore !== undefined).length, 8)
  assert.ok(result.evidence.length > 8 && result.evidence.length <= 16)
  assert.ok(result.evidence.reduce((n, c) => n + c.passage.length, 0) <= 6000)
  assert.ok(result.evidence.every((c) => c.passage === c.quote))
  assert.deepEqual(stages, ['search', 'rank'])
  assert.deepEqual(
    calls.map((c) => c.kind),
    ['query', 'rerank'],
  )
  assert.deepEqual(
    await db.query(
      'SELECT id,tokens FROM knowledge_calls WHERE owner_id=$1 ORDER BY created_at',
      [owner],
    ),
    calls.map(({ id, tokens }) => ({ id, tokens })),
  )
})

test('同正文副本只部分进入候选时，连续段落仍指向同一份文档', async (t) => {
  const { ask, add } = await setup(t)
  const body = Array.from({ length: 35 }, (_, i) => '段落' + i).join('\n')
  await add('原始/长文.md', body)
  await add('副本/长文.md', body)
  const { evidence, vector, lexical, unique } = await ask('段落')
  assert.deepEqual([vector, lexical, unique], [40, 20, 35])
  assert.equal(new Set(evidence.map((c) => c.id)).size, 1)
})

test('优先补齐并列条款各自的章节名，再按预算补邻段', async (t) => {
  const { ask, add } = await setup(t)
  const sections = Array.from({ length: 8 }, (_, i) => '## 分区' + i + '\n前言\n重点条款\n注释')
  await add('分区说明', sections.join('\n'))
  const { evidence } = await ask('重点')
  assert.equal(evidence.filter((c) => c.quote === '重点条款').length, 8)
  assert.equal(evidence.filter((c) => c.quote.startsWith('## 分区')).length, 8)
})

test('相同正文的不同路径只重排一次，另一章节的同句保留，本机原句单列', async (t) => {
  const { ask, add, sent } = await setup(t)
  const question = '赠券金额是多少？'
  const body = '# 普通用户\n积分在下周入账。'
  const first = await add('目录/手册.md', body)
  await add('副本/手册.md', body)
  const other = await add('特殊用户.md', '# 特殊用户\n积分在下周入账。')
  const local = await add('本地', '本机赠送 50 元券。', false)
  const hidden = await add('保密', '私有赠送 60 元券。', true, 'private')
  const blocked = [
    { id: hidden, ordinal: 1 },
    { id: local, ordinal: 1 },
  ]
  assert.deepEqual((await ask(question, hidden)).evidence, [])
  assert.deepEqual((await ask(question, local)).evidence, [])
  assert.deepEqual(sent, [])
  const { evidence, unique, local: quotes } = await ask(question, null, blocked)
  assert.equal(unique, 4)
  assert.equal(sent[1].length, 5)
  assert.equal(evidence.length, 4)
  assert.equal(evidence.filter((c) => c.quote === '积分在下周入账。').length, 2)
  assert.deepEqual(
    quotes.map((c) => c.quote),
    ['本机赠送 50 元券。'],
  )
  assert.doesNotMatch(JSON.stringify(sent), /本机|私有/)
  const scoped = await ask(question, first, [{ id: other, ordinal: 2 }])
  assert.deepEqual(
    scoped.evidence.map((c) => c.id),
    [first, first],
  )
  assert.deepEqual(scoped.local, [])
})

test('追问只按当前问题重排，另取上轮段落、标题及相邻上下文，不挤掉新话题', async (t) => {
  const { ask, add, sent } = await setup(t)
  const older = await add('历史', '# 上轮章节\n上轮甲\n上轮乙\n上轮丙\n上轮丁')
  const current = await add(
    '新资料',
    Array.from({ length: 40 }, (_, i) => '重点' + i).join('\n'),
  )
  const { evidence } = await ask('呢？', null, [{ id: older, ordinal: 4 }])
  assert.deepEqual(sent[0], ['呢？'])
  assert.equal(sent[1][0], '呢？')
  assert.doesNotMatch(JSON.stringify(sent), /上轮/)
  assert.ok(evidence.slice(0, 8).every((c) => c.id === current))
  assert.deepEqual(
    evidence
      .filter((c) => c.id === older)
      .map((c) => c.ordinal)
      .sort(),
    [1, 3, 4, 5],
  )
  assert.ok(evidence.length <= 16)
})

test('查询时撤权则停止重排，后续请求不发给百炼', async (t) => {
  const { ask, add, db, owner, provider, sent } = await setup(t)
  await add('公开资料', '数据以昨日为准。')
  provider.duringQuery = () => db.query('DELETE FROM user_roles WHERE user_id=$1', [owner])
  assert.deepEqual((await ask('何时生效')).evidence, [])
  assert.deepEqual((await ask('还有吗')).evidence, [])
  assert.deepEqual(sent, [['何时生效']])
})

test('重排期间被删除的文档不再返回，已取消请求不再外发', async (t) => {
  const { ask, add, db, provider, sent, controller } = await setup(t)
  const id = await add('公开资料', '数据以昨日为准。')
  await add('其他资料', '其他规则。')
  provider.duringRank = () => db.query('DELETE FROM knowledge_docs WHERE id=$1', [id])
  assert.deepEqual((await ask('生效', id, [{ id, ordinal: 1 }])).evidence, [])
  controller.abort()
  await assert.rejects(ask('还有吗'), { name: 'AbortError' })
  assert.equal(sent.length, 2)
})

test('主候选命中章节标题时优先带回对应规则，不越过下一章', async (t) => {
  const { add, ask } = await setup(t)
  for (let i = 0; i < 7; i++) await add('手册' + i, '# 主题' + i + '\n重点段落' + i)
  await add('编辑', '# 重点命令\n编辑说明\n最多保留若干步操作。\n# 其他主题\n无关内容')
  const hits = (await ask('重点命令')).evidence
  assert.ok(hits.some((c) => c.passage === '最多保留若干步操作。'))
  assert.ok(!hits.some((c) => c.passage === '无关内容'))
})
