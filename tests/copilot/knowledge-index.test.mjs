import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { database, lab } from './fixture.mjs'

async function waitForStage(promise) {
  const timeout = delay(3000, null, { ref: false }).then(() => {
    throw Error('等待索引阶段超时')
  })
  return Promise.race([promise, timeout])
}

async function setup(t) {
  const config = ['DASHSCOPE_API_KEY', 'DASHSCOPE_REGION', 'FLOWPILOT_INDEX_CONCURRENCY']
  const previous = config.map((name) => process.env[name])
  t.after(() =>
    config.forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name]
      else process.env[name] = previous[i]
    }),
  )
  delete process.env.FLOWPILOT_INDEX_CONCURRENCY
  process.env.DASHSCOPE_REGION = 'cn-beijing'
  process.env.DASHSCOPE_API_KEY = 'synthetic'
  const { db, actors, seedKnowledge } = await lab(t)
  const owner = actors.admin.id
  async function enqueue(body, cloud = true) {
    return (await seedKnowledge({ title: '规则.md', body, cloud })).id
  }
  async function status(id) {
    const [row] = await db.query('SELECT status FROM knowledge_docs WHERE id=$1', [id])
    return row?.status
  }
  return { db, owner, enqueue, status }
}

function cloud(t, respond) {
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { input } = JSON.parse(init.body)
    const failure = await respond(input)
    if (failure) return failure
    return Response.json({
      data: input.map((_, index) => ({ index, embedding: Array(512).fill(1) })),
      usage: { total_tokens: 7 },
    })
  })
  return database.dashScope()
}

test('多个后台执行者共享四个导入名额，在调用期间可见处理中状态，问答仍可检索', async (t) => {
  const { db, owner, enqueue } = await setup(t)
  await enqueue('会员赠券金额为 10 元券。', false)
  await database.indexNextDocument(db)
  for (let i = 1; i <= 6; i++) await enqueue('文档 ' + i)
  const gate = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const sent = []
  const provider = cloud(t, async ([text]) => {
    sent.push(text)
    if (sent.length === 4) ready.resolve()
    await gate.promise
  })
  const jobs = Array.from({ length: 4 }, () => database.indexNextDocument(db, provider))
  try {
    await waitForStage(ready.promise)
    const more = [
      database.indexNextDocument(db, provider),
      database.indexNextDocument(db, provider),
    ]
    jobs.push(...more)
    assert.deepEqual(
      await db.query(
        'SELECT status,count(*)::int AS n FROM knowledge_docs GROUP BY status ORDER BY status',
      ),
      [
        { status: 'embedding', n: 4 },
        { status: 'pending', n: 2 },
        { status: 'ready', n: 1 },
      ],
    )
    assert.deepEqual(await waitForStage(Promise.all(more)), [false, false])
    assert.match(
      (await database.retrieve(db, owner, true, '会员赠券金额是多少？'))[0].quote,
      /10 元/,
    )
  } finally {
    gate.resolve()
    await Promise.all(jobs)
  }
  assert.equal(sent.length, 4)
  assert.equal(new Set(sent).size, 4)
  assert.equal(await database.indexNextDocument(db, provider), true)
})

test('超过旧单篇、字数与切片上限的长文按十片串行索引到最后一段', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const body = [...Array(500).fill('长'.repeat(420)), '末段可检索'].join('\n')
  const id = await enqueue(body)
  const sizes = []
  let active = 0
  let peak = 0
  const provider = cloud(t, async (input) => {
    sizes.push(input.length)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
  })
  await database.indexNextDocument(db, provider)
  assert.equal(await status(id), 'ready')
  assert.equal(peak, 1)
  assert.deepEqual(sizes, [...Array(50).fill(10), 1])
  assert.deepEqual(
    await db.query('SELECT ordinal,passage FROM knowledge_chunks WHERE ordinal=501'),
    [{ ordinal: 501, passage: '末段可检索' }],
  )
  assert.equal(database.paragraphNumbers(body).at(-1), 501)
  await rollbackAfterImport(db)
  await assert.rejects(db.undoLastMigration(), /旧版.*300/)
  assert.equal(await status(id), 'ready')
  await db.runMigrations()
  assert.equal(await db.showMigrations(), false)
})

test('临时故障仅重发当前批次，最多三次重试，每次调用保留明细，永久错误不重试', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const id = await enqueue([...Array(10).fill('首批'), '尾批'].join('\n'))
  const calls = []
  const provider = cloud(t, ([text]) => {
    calls.push(text)
    if (text === '尾批' && calls.length < 5) return new Response(null, { status: 429 })
    if (text === '断网') throw new TypeError('fetch failed')
    if (text === '无权') return new Response(null, { status: 403 })
  })
  await database.indexNextDocument(db, provider)
  assert.equal(await status(id), 'ready')
  const offline = await enqueue('断网')
  await database.indexNextDocument(db, provider)
  assert.equal(await status(offline), 'failed')
  const denied = await enqueue('无权')
  await database.indexNextDocument(db, provider)
  assert.equal(await status(denied), 'failed')
  assert.deepEqual(calls, [
    '首批',
    '尾批',
    '尾批',
    '尾批',
    '尾批',
    '断网',
    '断网',
    '断网',
    '断网',
    '无权',
  ])
  assert.deepEqual(
    await db.query('SELECT count(*)::int AS n,sum(tokens)::int AS tokens FROM knowledge_calls'),
    [{ n: 10, tokens: 14 }],
  )
  assert.equal(
    (
      await db.query(
        "SELECT id FROM knowledge_docs WHERE status='failed' AND error IS NOT NULL",
      )
    ).length,
    2,
  )
})

test('无效向量响应不会按网络错误重试', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const provider = cloud(t, ([text]) =>
    Response.json(text === '空响应' ? null : { data: [null] }),
  )
  for (const body of ['空响应', '空向量']) {
    const id = await enqueue(body)
    await database.indexNextDocument(db, provider)
    assert.equal(await status(id), 'failed')
  }
  assert.deepEqual(await db.query('SELECT count(*)::int AS n FROM knowledge_calls'), [{ n: 2 }])
})

test('替换失败保留原版并清空半成品，重试完成后仅剩新版', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const old = await enqueue('旧资料', false)
  await database.indexNextDocument(db)
  const next = await enqueue([...Array(10).fill('新版'), '末段'].join('\n'))
  await db.query('UPDATE knowledge_docs SET replaces_id=$1 WHERE id=$2', [old, next])
  let invalid = true
  const provider = cloud(t, ([text]) => {
    if (invalid && text === '末段') return Response.json({ data: [] })
  })
  await database.indexNextDocument(db, provider)
  assert.equal(await status(next), 'failed')
  assert.deepEqual(await db.query('SELECT passage FROM knowledge_chunks'), [
    { passage: '旧资料' },
  ])
  assert.equal(await status(old), 'ready')
  invalid = false
  await db.query("UPDATE knowledge_docs SET status='pending',error=NULL WHERE id=$1", [next])
  await database.indexNextDocument(db, provider)
  assert.equal(await status(old), undefined)
  assert.equal(await status(next), 'ready')
  assert.deepEqual(
    await db.query(
      'SELECT document_id,count(*)::int AS n FROM knowledge_chunks GROUP BY document_id',
    ),
    [{ document_id: next, n: 11 }],
  )
})

test('外调期间删除旧版级联取消候选，迟到响应不再写片段或发下一批', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const old = await enqueue('稳定版', false)
  await database.indexNextDocument(db)
  const next = await enqueue(Array(11).fill('取消').join('\n'))
  await db.query('UPDATE knowledge_docs SET replaces_id=$1 WHERE id=$2', [old, next])
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let attempts = 0
  const provider = cloud(t, async () => {
    attempts++
    started.resolve()
    await gate.promise
  })
  const job = database.indexNextDocument(db, provider, 1)
  try {
    await waitForStage(started.promise)
    await db.query('DELETE FROM knowledge_docs WHERE id=$1', [old])
    assert.equal(await status(next), undefined)
    await enqueue('仍排队', false)
    assert.equal(await database.indexNextDocument(db, provider, 1), false)
  } finally {
    gate.resolve()
    await job
  }
  assert.equal(attempts, 1)
  assert.deepEqual(await db.query('SELECT passage FROM knowledge_chunks'), [])
  assert.equal(await status(next), undefined)
  assert.equal(await database.indexNextDocument(db, provider, 1), true)
  assert.deepEqual(await db.query('SELECT tokens FROM knowledge_calls'), [{ tokens: 7 }])
})

test('回收过期任务后原执行者再返回不会破坏已恢复的索引', async (t) => {
  const { db, enqueue, status } = await setup(t)
  const id = await enqueue(Array(11).fill('恢复').join('\n'))
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let attempts = 0
  const provider = cloud(t, async () => {
    if (++attempts === 2) {
      started.resolve()
      await gate.promise
      return new Response(null, { status: 403 })
    }
  })
  const job = database.indexNextDocument(db, provider, 1)
  try {
    await waitForStage(started.promise)
    await db.query("UPDATE knowledge_index_leases SET expires_at=now()-interval '1 second'")
    assert.equal(await database.indexNextDocument(db, provider, 1), true)
  } finally {
    gate.resolve()
    await job
  }
  assert.equal(await status(id), 'ready')
  assert.deepEqual(await db.query('SELECT count(*)::int AS n FROM knowledge_chunks'), [
    { n: 11 },
  ])
})

async function rollbackAfterImport(db) {
  const index = db.migrations.findIndex(
    (m) => m.constructor.name === 'KnowledgeImport1797292817000',
  )
  assert.ok(index >= 0)
  for (let i = db.migrations.length - 1; i > index; i--) await db.undoLastMigration()
}

test('迁移往返保留旧资料，新版建立索引时只有原版可检索', async (t) => {
  const { db, owner, enqueue, status } = await setup(t)
  const old = await enqueue('会员赠券金额为 10 元券。', false)
  await database.indexNextDocument(db)
  await rollbackAfterImport(db)
  await db.undoLastMigration()
  await db.runMigrations()
  const next = await enqueue('会员赠券金额为 20 元券。')
  await db.query('UPDATE knowledge_docs SET replaces_id=$1 WHERE id=$2', [old, next])
  const provider = cloud(t, () => {})
  let job
  try {
    await db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(157229,0)')
      job = database.indexNextDocument(db, provider)
      for (let i = 0; i < 100 && (await status(next)) !== 'indexing'; i++) await delay(10)
      assert.equal(await status(next), 'indexing')
      const hits = await database.retrieve(db, owner, true, '会员赠券金额是多少？')
      assert.deepEqual(
        hits.map((h) => h.id),
        [old],
      )
    })
  } finally {
    await job
  }
  assert.equal(await status(old), undefined)
  assert.equal(await status(next), 'ready')
})

test('两个 Worker 一次轮询就能按全局配置补位，不必等待同批慢文档或下一轮心跳', async (t) => {
  const { knowledgeWorker } = await import('../../apps/worker/dist/knowledge.js')
  const { db, enqueue, status } = await setup(t)
  const ids = []
  for (let i = 1; i <= 5; i++) ids.push(await enqueue(String(i)))
  const gate = Promise.withResolvers()
  const last = Promise.withResolvers()
  const texts = []
  let peak = 0
  let active = 0
  const provider = cloud(t, async ([text]) => {
    texts.push(text)
    peak = Math.max(peak, ++active)
    if (texts.length === 1) await gate.promise
    await delay(10)
    active--
    if (texts.length === 5) last.resolve()
  })
  const errors = []
  process.env.FLOWPILOT_INDEX_CONCURRENCY = '2'
  const workers = [1, 2].map(() => knowledgeWorker(db, provider, (error) => errors.push(error)))
  try {
    for (const worker of workers) worker.poll()
    await waitForStage(last.promise)
    assert.equal(await status(ids[Number(texts[0]) - 1]), 'embedding')
    assert.equal(new Set(texts).size, 5)
    assert.equal(peak, 2)
  } finally {
    gate.resolve()
    await Promise.all(workers.map((worker) => worker.close()))
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(
    await db.query("SELECT count(*)::int AS n FROM knowledge_docs WHERE status='ready'"),
    [{ n: 5 }],
  )
})
