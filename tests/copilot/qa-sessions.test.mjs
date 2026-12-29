import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database, lab } from './fixture.mjs'

const input = (question, conversation, documentId) => ({
  requestId: randomUUID(),
  question,
  documentId,
  sessionId: conversation?.id,
  previousId: conversation?.turns.at(-1).id,
})
const ask = 'knowledge/ask'
const sessions = 'knowledge/sessions'
const spring = {
  title: '春季活动',
  body: '春季活动赠送 20 元券。\n优惠券有效期为 7 天。\n每人限领一次。',
  visibility: 'public',
}
const question = '春季活动赠券金额是多少？'
async function upload({ seedKnowledge, db }, doc) {
  const { id } = await seedKnowledge(doc)
  assert.ok(await database.indexNextDocument(db))
  return id
}

test('独立提问可连续追问、切换范围和回看原句，未命中不拼凑内容', async (t) => {
  const app = await lab(t)
  const { api } = app
  const first = await upload(app, spring)
  const second = await upload(app, {
    ...spring,
    title: '夏季活动',
    body: '夏季活动赠送 30 元券。\n优惠券有效期为 60 天。',
  })
  const a = await api(ask, input(question))
  assert.equal(a.turns[0].citations[0].quote, '春季活动赠送 20 元券。')
  assert.equal(a.turns[0].documentId, null)
  const b = await api(ask, input('那有效期呢？', a))
  assert.deepEqual(
    b.turns[1].citations.map((c) => c.id),
    [first],
  )
  assert.equal(b.turns[1].citations[0].ordinal, 2)
  const c = await api(ask, input('每人限领几次？', b))
  assert.equal(c.turns[2].citations[0].quote, '每人限领一次。')
  const d = await api(ask, input('那有效期呢？', c, second))
  assert.equal(d.turns[3].documentId, second)
  assert.equal(d.turns[3].citations[0].quote, '优惠券有效期为 60 天。')
  const e = await api(ask, input('生日礼包有什么？', d, second))
  assert.deepEqual(e.turns[4].citations, [])
  assert.equal(e.turns[4].unavailable, false)
  assert.deepEqual(await api(sessions + '/' + a.id), e)
  assert.equal((await api(sessions))[0].title, question)
})

test('历史 ZIP 文档的检索、问答和会话回看只展示末级文件名', async (t) => {
  const app = await lab(t)
  const id = await upload(app, { ...spring, title: '导入文档/02-编排/春季活动.md' })
  const [source] = await app.api('knowledge/search', { question })
  assert.equal(source.title, '春季活动.md')
  const session = await app.api(ask, input(question, undefined, id))
  const saved = await app.api(sessions + '/' + session.id)
  assert.equal(session.turns[0].citations[0].title, '春季活动.md')
  assert.deepEqual(saved, session)
})

test('拆块和空行不改变引用的原文段号', async (t) => {
  const app = await lab(t)
  const id = await upload(app, { ...spring, body: '说明。'.repeat(301) + '\n\n' + spring.body })
  const answer = await app.api(ask, input(question, undefined, id))
  const source = answer.turns[0].citations[0]
  assert.equal(source.ordinal, 2)
  assert.equal(source.title, spring.title)
  assert.equal(source.passage, '春季活动赠送 20 元券。')
})

test('不能越权列出、续问、删除或从失效文档回看原文', async (t) => {
  const app = await lab(t)
  const { api, http, db, actors } = app
  const id = await upload(app, spring)
  const a = await api(ask, input(question, undefined, id))
  const path = sessions + '/' + a.id
  assert.deepEqual(await api(sessions, undefined, 'other'), [])
  assert.equal((await http(path, undefined, 'other')).status, 404)
  assert.equal((await http(path, undefined, 'other', 'DELETE')).status, 404)
  assert.equal((await http(ask, input('有效期？', a), 'other')).status, 404)
  await db.query("UPDATE knowledge_docs SET visibility='private' WHERE id=$1", [id])
  const hidden = await api(path)
  assert.deepEqual(hidden.turns[0].citations, [])
  assert.equal(hidden.turns[0].unavailable, true)
  assert.equal((await http(ask, input('有效期？', a, id))).status, 422)
  assert.equal((await http(ask, input(question, undefined, id))).status, 422)
  assert.equal((await api(path)).turns.length, 1)
  await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.operator.id])
  assert.equal((await http(sessions)).status, 403)
  assert.equal((await http(path)).status, 403)
  assert.equal((await http(ask, input(question))).status, 403)
  assert.equal((await http(path, undefined, 'operator', 'DELETE')).status, 403)
})

test('请求幂等、并发末轮校验和删除仅影响当前会话', async (t) => {
  const app = await lab(t)
  const { api, http, db } = app
  const id = await upload(app, spring)
  const first = input(question)
  const [a, replay] = await Promise.all([api(ask, first), api(ask, first)])
  assert.deepEqual(replay, a)
  assert.equal((await http(ask, { ...first, question: '不同的问题' })).status, 409)
  const responses = await Promise.all(
    ['有效期？', '每人限领几次？'].map((q) => http(ask, input(q, a))),
  )
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409])
  const b = await api(sessions + '/' + a.id)
  assert.equal(b.turns.length, 2)
  const c = await api(ask, input(question, undefined, id))
  assert.equal((await api(sessions)).length, 2)
  assert.equal((await http(sessions + '/' + a.id, undefined, 'operator', 'DELETE')).status, 204)
  assert.equal((await http(sessions + '/' + a.id)).status, 404)
  assert.equal((await http(ask, input('有效期？', b))).status, 404)
  assert.deepEqual(
    (await api(sessions)).map((s) => s.id),
    [c.id],
  )
  assert.deepEqual(await api(sessions + '/' + c.id), c)
  assert.equal((await api('knowledge/' + id)).body, spring.body)
  assert.equal((await db.query('SELECT * FROM knowledge_turns')).length, 1)
})

test('校验独立问答请求，不接受未完成索引、非法范围或客户端注入上下文', async (t) => {
  const { seedKnowledge, api, http } = await lab(t)
  const { id } = await seedKnowledge(spring)
  assert.equal((await http(ask, input(question, undefined, id))).status, 422)
  for (const fields of [
    { question: ' ' },
    { question: 'x'.repeat(501) },
    { documentId: 'bad' },
    { sessionId: randomUUID() },
    { previousId: randomUUID() },
    { citations: [] },
  ]) {
    assert.equal((await http(ask, { ...input(question), ...fields })).status, 400)
  }
  assert.deepEqual(await api(sessions), [])
})

test('百炼检索失败可重试，等待期间撤权不保存、不返回原文', async (t) => {
  let mode = 'fail'
  const retrieval = {
    async embed(inputs) {
      return inputs.map(() => JSON.stringify(Array(512).fill(1)))
    },
    async rank(_question, docs) {
      if (mode === 'fail') throw new database.RetrievalError()
      if (mode === 'revoke') {
        await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.operator.id])
      }
      return docs.map((_, index) => ({ index, score: 1 }))
    },
  }
  const { seedKnowledge, api, http, actors, db } = await lab(t, { retrieval })
  const doc = await seedKnowledge({ ...spring, cloud: true })
  await database.indexNextDocument(db, retrieval)
  const body = input(question, undefined, doc.id)
  assert.equal((await http(ask, body)).status, 503)
  assert.deepEqual(await api(sessions), [])
  mode = 'retry'
  const first = await api(ask, body)
  assert.equal(first.turns[0].citations[0].quote, '春季活动赠送 20 元券。')
  mode = 'revoke'
  const result = await http(ask, input('那有效期呢？', first, doc.id))
  assert.equal(result.status, 403)
  assert.doesNotMatch(await result.text(), /7 天/)
  assert.equal((await db.query('SELECT * FROM knowledge_turns')).length, 1)
})

test('未命中后的省略式追问不会引用其他活动，新主题仍可直接提问', async (t) => {
  const app = await lab(t)
  await upload(app, spring)
  const missing = await app.api(ask, input('冬季活动赠券金额是多少？'))
  assert.deepEqual(missing.turns[0].citations, [])
  const follow = await app.api(ask, input('那有效期呢？', missing))
  assert.deepEqual(follow.turns[1].citations, [])
  const fresh = await app.api(ask, input(question, follow))
  assert.equal(fresh.turns[2].citations[0].quote, '春季活动赠送 20 元券。')
})

test('问题向量生成期间撤销管理员权限，私有原文不能发给重排服务', async (t) => {
  let reranked = false
  const retrieval = {
    async embed(inputs, kind) {
      if (kind === 'query') {
        await db.query("UPDATE user_roles SET role_code='operator' WHERE user_id=$1", [
          actors.admin.id,
        ])
      }
      return inputs.map(() => JSON.stringify(Array(512).fill(1)))
    },
    async rank(_question, docs) {
      reranked = true
      return docs.map((_, index) => ({ index, score: 1 }))
    },
  }
  const { seedKnowledge, api, http, actors, db } = await lab(t, { retrieval })
  const doc = await seedKnowledge({ ...spring, visibility: 'private', cloud: true })
  await database.indexNextDocument(db, retrieval)
  const result = await http(ask, input(question, undefined, doc.id), 'admin')
  assert.equal(result.status, 403)
  assert.equal(reranked, false)
  assert.deepEqual(await api(sessions, undefined, 'admin'), [])
})
