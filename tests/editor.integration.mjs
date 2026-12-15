import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { isolatedDb } from './isolated-db.mjs'
import database from '../packages/database/dist/index.js'
import c from '../packages/contracts/dist/index.js'

test('已有草稿迁移保留修订和描述，回退仅移除画布版本表', async (t) => {
  const { db, cfg } = await isolatedDb(t)
  const applied = await db.runMigrations()
  async function beforeVersions() {
    for (const migration of applied.slice().reverse()) {
      await db.undoLastMigration()
      if (migration.name.startsWith('WorkflowVersions')) return
    }
    assert.fail('找不到画布修订迁移')
  }
  await beforeVersions()
  await database.seedDemo(db, cfg)
  await db.query(
    "INSERT INTO workflows(owner_id,title,brief,revision) SELECT id,'旧草稿','原规则',7 FROM users LIMIT 1",
  )
  await db.runMigrations()
  const [row] = await db.query(
    'SELECT title,brief,revision,definition,layout FROM workflow_versions',
  )
  assert.deepEqual(row, { title: '旧草稿', brief: '原规则', revision: 7, ...c.emptyDocument() })
  await beforeVersions()
  assert.deepEqual(await db.query('SELECT title,brief,revision FROM workflows'), [
    { title: '旧草稿', brief: '原规则', revision: 7 },
  ])
})

function make(...types) {
  const doc = c.emptyDocument()
  for (const type of types) {
    const { nodes, edges } = doc.definition
    if (nodes.length) edges.push({ source: nodes.at(-1).id, sourcePort: 'next', target: type })
    doc.layout[type] = { x: 100, y: nodes.length * 120 }
    nodes.push(c.createNode(type))
  }
  doc.viewport = { x: 15, y: 15, zoom: 0.7 }
  return doc
}

test('画布校验、版本隔离、历史只读、元数据兼容、失效变量和非法输入保护', async (t) => {
  await withHttp(t, async ({ db, login, request }) => {
    const a = await login('operator-a'),
      d = await login('operator-d')
    const doc = make('register', 'copy', 'sms', 'end')
    doc.definition.nodes[2].config.message = '{{copy.text}}'
    const body = { title: '新人转化', brief: '测试', document: doc }
    const created = await (await request('/workflows', a, body)).json()
    assert.deepEqual(created.document, doc)
    const path = '/workflows/' + created.id
    const validate = async (doc) => request(path + '/validate', a, doc)
    assert.deepEqual(await (await validate(doc)).json(), { valid: true, issues: [] })
    assert.equal((await request(path + '/validate', d, doc)).status, 404)
    assert.equal((await request(path + '/versions/1', d)).status, 404)
    assert.equal((await request(path + '/versions/2', a)).status, 404)
    const broken = make('register', 'sms', 'end')
    broken.definition.nodes[1].config.message = '{{copy.text}}'
    const report = await (await validate(broken)).json()
    assert(!report.valid)
    assert.deepEqual(
      report.issues.map((i) => [i.nodeId, i.field]),
      [['sms', 'message']],
    )
    const save = (document, baseRevision = 1) =>
      request(path + '/draft', a, { ...body, document, baseRevision }, 'PUT')
    for (const [type, config, key] of [
      ['delay', { duration: -1 }, 'duration'],
      ['coupon', { template: '  ' }, 'template'],
      [
        'condition',
        {
          when: { logic: 'or', rules: [{ field: 'user.level', operator: 'gt', value: 'abc' }] },
        },
        'value',
      ],
    ]) {
      const bad = make('manual', 'user', type)
      Object.assign(bad.definition.nodes.at(-1).config, config)
      for (const result of [await validate(bad), await save(bad)]) {
        assert.equal(result.status, 400)
        assert((await result.json()).issues.some((i) => i.field.endsWith(key)))
      }
    }
    const first = await (await request(path, a)).json()
    assert.deepEqual(first, created)
    assert.deepEqual((await (await save(undefined)).json()).document, doc)
    assert.equal((await save(broken)).status, 409)
    assert.equal((await save(c.emptyDocument(), 2)).status, 200)
    assert.deepEqual((await (await request(path, a)).json()).document, c.emptyDocument())
    assert.deepEqual(await (await request(path + '/versions/1', a)).json(), first)
    assert.deepEqual((await (await request(path + '/versions/2', a)).json()).document, doc)
    assert.equal((await db.query('SELECT * FROM workflow_versions')).length, 3)
  })
})
