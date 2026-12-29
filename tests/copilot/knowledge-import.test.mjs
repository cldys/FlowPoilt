import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { database, lab } from './fixture.mjs'

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url))
const { ZipWriter, Uint8ArrayWriter, TextReader } = require('@zip.js/zip.js')
const imports = 'knowledge/imports'
const preview = imports + '/preview'
const admin = 'admin'
const standalone = { replacesId: null, candidateId: null }
const retrieval = {
  embed: async (parts) => parts.map(() => JSON.stringify(Array(512).fill(1))),
  rank: async (_, parts) => parts.map((_, index) => ({ index, score: 1 })),
}
const single = [['活动.md', '会员满 100 元赠送 10 元券。']]
function form(files = single, token) {
  const data = new FormData()
  for (const [name, body] of files) data.append('files', new Blob([body]), name)
  if (token) data.append('token', token)
  return data
}
async function submit(api, files = single) {
  const plan = await api(preview, form(files), admin)
  return api(imports, form(files, plan.token), admin)
}

test('仅管理员按公开百炼导入，禁用时拒绝，旧手填接口不可用', async (t) => {
  const { http, db } = await lab(t)
  for (const path of [preview, imports]) {
    assert.equal((await http(path, form())).status, 403)
    const disabled = await http(path, form(), admin)
    assert.equal(disabled.status, 400)
    assert.match((await disabled.json()).message, /百炼/)
  }
  const legacy = { title: 'a', body: 'test', visibility: 'private', cloud: false }
  assert.equal((await http('knowledge', legacy, admin)).status, 404)
  assert.deepEqual(await db.query('SELECT id FROM knowledge_docs'), [])
})

test('直接上传超过旧 JSON、单篇和片段上限，保留文件名与完整内容', async (t) => {
  const { api, db, http } = await lab(t, { retrieval })
  const body = '营销活动说明。'.repeat(110000)
  const files = [['活动说明.md', body]]
  const plan = await api(preview, form(files), admin)
  assert.deepEqual(plan.added, ['活动说明.md'])
  assert.deepEqual((await api('knowledge')).documents, [])
  assert.equal((await http(imports, form(files), admin)).status, 400)
  assert.equal((await http(imports, form(single, plan.token), admin)).status, 409)
  const { batchId } = await api(imports, form(files, plan.token), admin)
  const [doc] = (await api('knowledge')).documents
  assert.equal(doc.title, '活动说明.md')
  assert.equal(doc.visibility, 'public')
  assert.equal(doc.cloud, true)
  assert.equal(doc.status, 'pending')
  assert.equal(doc.batchId, batchId)
  assert.ok(Date.parse(doc.createdAt))
  assert.equal((await db.query('SELECT body FROM knowledge_docs'))[0].body.length, body.length)
})

test('百篇一次确认，只处理新增和变化，过期预览及并发重复提交不会覆盖', async (t) => {
  const { api, http, db, seedKnowledge } = await lab(t, { retrieval })
  const files = Array.from({ length: 100 }, (_, i) => ['活动' + i + '.md', '规则' + i])
  for (const [i, [title, body]] of files.slice(0, 80).entries())
    await seedKnowledge({ title, body: i < 70 ? body : '旧版', cloud: true })
  await seedKnowledge({ title: files[80][0], body: '私有', visibility: 'private' })
  await db.query("UPDATE knowledge_docs SET status='ready'")
  const plan = await api(preview, form(files), admin)
  assert.equal(plan.added.length, 20)
  assert.equal(plan.replaced.length, 10)
  assert.equal(plan.skipped.length, 70)
  const responses = await Promise.all(
    [1, 2].map(() => http(imports, form(files, plan.token), admin)),
  )
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409])
  const { batchId } = await responses.find((r) => r.ok).json()
  const { documents } = await api('knowledge')
  const changed = documents.filter((d) => d.batchId === batchId)
  assert.equal(changed.length, 30)
  assert.equal(changed.filter((d) => d.replacesId).length, 10)
  assert.ok(changed.every((d) => d.cloud && d.status === 'pending'))
  assert.equal(documents.length, 110)
  assert.equal(
    (await db.query("SELECT id FROM audit_events WHERE action='knowledge.created'")).length,
    30,
  )
})

test('替换失败时仍查旧版，批量重试后切换，旧引用失效且不能扩大查询范围', async (t) => {
  const { api, http, db } = await lab(t, { retrieval })
  await submit(api)
  await database.indexNextDocument(db, retrieval)
  const [old] = (await api('knowledge')).documents
  const question = '赠券金额是多少'
  const ask = () => ({ question, documentId: old.id, requestId: randomUUID() })
  const history = await api('knowledge/ask', ask())
  assert.equal(history.turns[0].citations[0].id, old.id)
  const next = [['活动.md', '会员满 100 元赠送 20 元券。']]
  const plan = await api(preview, form(next), admin)
  assert.deepEqual(plan.replaced, ['活动.md'])
  const { batchId } = await api(imports, form(next, plan.token), admin)
  await database.indexNextDocument(db, {
    embed: async () => {
      throw new Error('synthetic')
    },
  })
  const failed = (await api('knowledge')).documents.find((d) => d.batchId === batchId)
  assert.equal(failed.status, 'failed')
  assert.ok(failed.error)
  assert.equal((await api('knowledge/search', { question }))[0].id, old.id)
  for (const route of [
    'knowledge/' + failed.id + '/retry',
    imports + '/' + batchId + '/retry',
  ]) {
    assert.equal((await http(route, {})).status, 403)
  }
  assert.equal((await http(imports + '/' + batchId + '/retry', {}, admin)).status, 204)
  await database.indexNextDocument(db, retrieval)
  assert.deepEqual(
    (await api('knowledge')).documents.map((d) => d.id),
    [failed.id],
  )
  assert.equal((await api('knowledge/search', { question }))[0].id, failed.id)
  assert.equal((await api('knowledge/sessions/' + history.id)).turns[0].unavailable, true)
  assert.equal((await http('knowledge/ask', ask())).status, 422)
  const path = 'knowledge/' + failed.id
  assert.equal((await http(path, undefined, 'operator', 'DELETE')).status, 403)
  assert.equal((await http(path, standalone, admin, 'DELETE')).status, 204)
  assert.equal((await http(path)).status, 404)
  assert.deepEqual(await db.query('SELECT ordinal FROM knowledge_chunks'), [])
})

test('删除候选保留原版，删除原版取消替换，重试不能恢复已删除的版本', async (t) => {
  const { api, http, db } = await lab(t, { retrieval })
  await submit(api)
  await database.indexNextDocument(db, retrieval)
  const [old] = (await api('knowledge')).documents
  const next = [['活动.md', '新版规则。']]
  const remove = (id, expected) => http('knowledge/' + id, expected, admin, 'DELETE')
  for (const original of [false, true]) {
    const { batchId } = await submit(api, next)
    const current = (await api('knowledge')).documents.find((d) => d.batchId === batchId)
    await db.query("UPDATE knowledge_docs SET status='failed' WHERE id=$1", [current.id])
    const retry = 'knowledge/' + current.id + '/retry'
    assert.equal((await http(retry, {}, admin)).status, 204)
    assert.equal(
      (
        await remove(
          original ? old.id : current.id,
          original
            ? { ...standalone, candidateId: current.id }
            : { ...standalone, replacesId: old.id },
        )
      ).status,
      204,
    )
    assert.equal((await http(retry, {}, admin)).status, 404)
    assert.equal((await api('knowledge')).documents.length, original ? 0 : 1)
  }
})

test('ZIP 递归导入路径互异的同名文件，过滤附件，整批再传不重复处理', async (t) => {
  const { api, http, db } = await lab(t, { retrieval })
  const writer = new ZipWriter(new Uint8ArrayWriter())
  await writer.add('目录/README.md', new TextReader('目录规则'))
  await writer.add('README.md', new TextReader('根目录规则'))
  await writer.add('目录/.DS_Store', new TextReader('忽略'))
  const files = [['规则.zip', await writer.close()]]
  await submit(api, files)
  const result = await api(preview, form(files), admin)
  assert.deepEqual(result.skipped, ['README.md', 'README.md'])
  assert.equal((await api(imports, form(files, result.token), admin)).batchId, null)
  assert.deepEqual(
    await db.query('SELECT title, body FROM knowledge_docs ORDER BY body COLLATE "C"'),
    [
      { title: 'README.md', body: '根目录规则' },
      { title: '目录/README.md', body: '目录规则' },
    ],
  )
  const invalid = [['a.zip', 'not a zip']]
  for (const data of [
    invalid,
    [...files, ...single],
    Array.from({ length: 201 }, (_, i) => [i + '.md', 'abc']),
  ]) {
    assert.equal((await http(preview, form(data), admin)).status, 400)
  }
  assert.equal((await api('knowledge')).documents.length, 2)
  await database.indexNextDocument(db, retrieval)
  await database.indexNextDocument(db, retrieval)
  const update = new ZipWriter(new Uint8ArrayWriter())
  await update.add('目录/README.md', new TextReader('目录规则更新'))
  await update.add('README.md', new TextReader('根目录规则'))
  const changed = [['规则.zip', await update.close()]]
  const plan = await api(preview, form(changed), admin)
  assert.deepEqual(plan.replaced, ['README.md'])
  assert.deepEqual(plan.skipped, ['README.md'])
  await api(imports, form(changed, plan.token), admin)
  await database.indexNextDocument(db, retrieval)
  const { documents } = await api('knowledge')
  assert.deepEqual(
    documents.map((doc) => doc.title),
    ['README.md', 'README.md'],
  )
  const details = await Promise.all(documents.map((doc) => api('knowledge/' + doc.id)))
  assert.ok(details.every((doc) => doc.title === 'README.md'))
  assert.deepEqual(
    new Set(details.map((doc) => doc.body)),
    new Set(['根目录规则', '目录规则更新']),
  )
})

test('外部上传字段不能改写配置，管理员无法删除他人的私有文档', async (t) => {
  const { api, http, db, actors } = await lab(t, { retrieval })
  const data = form(single, (await api(preview, form(single), admin)).token)
  data.append('visibility', 'private')
  assert.equal((await http(imports, data, admin)).status, 400)
  const [{ id }] = await db.query(
    "INSERT INTO knowledge_docs(owner_id,title,body,visibility,status) VALUES($1,'活动.md','不可见','private','failed') RETURNING id",
    [actors.other.id],
  )
  assert.equal((await http('knowledge/' + id, standalone, admin, 'DELETE')).status, 404)
  assert.equal((await http('knowledge/' + id + '/retry', {}, admin)).status, 404)
  assert.equal((await api(preview, form(single), admin)).added.length, 1)
  assert.deepEqual(await db.query('SELECT id,status FROM knowledge_docs'), [
    { id, status: 'failed' },
  ])
})

test('空文档和非法编码只列入预览错误，不阻止其余文件导入', async (t) => {
  const { api, http } = await lab(t, { retrieval })
  const files = [...single, ['空白.md', '  '], ['损坏.md', Buffer.from([0xff])]]
  const invalid = await http(preview, form(files.slice(1)), admin)
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).message, /空白\.md.*损坏\.md/)
  const plan = await api(preview, form(files), admin)
  assert.deepEqual(plan.added, ['活动.md'])
  assert.equal(plan.rejected.length, 2)
  assert.match(plan.rejected[0], /空白\.md.*空/)
  assert.match(plan.rejected[1], /损坏\.md.*UTF-8/)
  await api(imports, form(files, plan.token), admin)
  assert.deepEqual(
    (await api('knowledge')).documents.map((d) => d.title),
    ['活动.md'],
  )
})

test('删除确认绑定版本关系，新增替换或完成切换后旧确认均不能删除', async (t) => {
  const { db, api, http } = await lab(t, { retrieval })
  await submit(api)
  await database.indexNextDocument(db, retrieval)
  const [old] = (await api('knowledge')).documents
  await submit(api, [['活动.md', '新活动规则']])
  const next = (await api('knowledge')).documents.find((doc) => doc.replacesId === old.id)
  const remove = (id, replacesId = null, candidateId = null) =>
    http('knowledge/' + id, { replacesId, candidateId }, admin, 'DELETE')
  assert.equal((await remove(old.id)).status, 409)
  assert.equal((await api('knowledge')).documents.length, 2)
  await database.indexNextDocument(db, retrieval)
  assert.equal((await remove(next.id, old.id)).status, 409)
  assert.deepEqual(
    (await api('knowledge')).documents.map((d) => d.id),
    [next.id],
  )
  assert.equal((await remove(next.id)).status, 204)
})

test('提交等待期间撤销管理员角色，不得继续发布和排队', async (t) => {
  const { api, http, db, actors } = await lab(t, { retrieval })
  const plan = await api(preview, form(single), admin)
  let submission
  await db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(157229,0)')
    submission = http(imports, form(single, plan.token), admin)
    for (let i = 0; i < 100; i++) {
      const [blocked] = await tx.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
     AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
     AND classid=157229 AND objid=0 AND NOT granted`)
      if (blocked) break
      if (i === 99) assert.fail('提交未等候版本锁')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await tx.query('DELETE FROM user_roles WHERE user_id=$1', [actors.admin.id])
  })
  assert.equal((await submission).status, 403)
  assert.deepEqual(await db.query('SELECT id FROM knowledge_docs'), [])
  assert.deepEqual(await db.query('SELECT id FROM audit_events'), [])
})

test('重排期间删除文档，检索不再返回旧片段', async (t) => {
  const provider = {
    ...retrieval,
    async rank(question, parts) {
      assert.equal((await http('knowledge/' + doc.id, standalone, admin, 'DELETE')).status, 204)
      return retrieval.rank(question, parts)
    },
  }
  const { api, http, db } = await lab(t, { retrieval: provider })
  await submit(api)
  await database.indexNextDocument(db, provider)
  const [doc] = (await api('knowledge')).documents
  assert.deepEqual(await api('knowledge/search', { question: '赠券金额是多少' }), [])
})
