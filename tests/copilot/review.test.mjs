import assert from 'node:assert/strict'
import { scoreReview } from './score.mjs'
import test from 'node:test'
import { lab, contracts as c, modelReplies, rewardFindings } from './fixture.mjs'

test('预审评测区分解析率、业务命中、误报和漏报', async (t) => {
  const { gateway } = await lab(t)
  const replies = [
    [{ nodeId: 'coupon', field: 'limit' }],
    [{ nodeId: 'condition', field: 'operator' }],
    [],
    null,
  ]
  const server = await gateway((body, frame) => {
    const findings = replies.shift()
    frame({
      choices: [
        {
          delta: { content: findings ? JSON.stringify({ findings }) : '{' },
          finish_reason: 'stop',
        },
      ],
    })
  })
  const result = await scoreReview(server)
  assert.equal(result.parseRate, 0.75)
  assert.equal(result.accuracy, 0.25)
  assert.equal(result.falsePositives, 1)
  assert.equal(result.falseNegatives, 3)
  assert.ok(result.cases.every((x) => x.call.promptVersion === 'review-v1'))
})
function broken() {
  const d = c.template('reward')
  d.definition.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
  d.definition.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  return d
}
test('T05 · 错单定位、拒绝后确认两项修复，独立重跑才改变结果', async (t) => {
  const { draft, browser, api, db, gateway } = await lab(t)
  const review = JSON.stringify({ findings: rewardFindings })
  await modelReplies(gateway, review, review)
  const saved = await draft(broken(), c.rewardBrief)
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 800 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('仿真预检').click()
  await button('确认并运行').click()
  const score = page.locator('.labStatus b')
  await page.getByText('3 / 5 笔符合预期', { exact: true }).waitFor()
  for (const decision of ['拒绝', '确认应用']) {
    await button('AI 预审本轮').click()
    await button('开始预审').click()
    await button(decision).waitFor()
    const patch = page.locator('.aiProposal').last()
    await page
      .getByRole('group', { name: '提案预览' })
      .getByText(/仿真使用原稿/)
      .waitFor()
    assert.equal(await patch.getByRole('rowheader').count(), 2)
    const panel = page.locator('.copilot [role="log"]')
    const [log, preview, report] = await Promise.all([
      panel.boundingBox(),
      patch.boundingBox(),
      page.locator('.lab').boundingBox(),
    ])
    assert.ok(log.height > 360 && log.x >= report.x + report.width)
    assert.ok(preview.y >= log.y && preview.y + preview.height <= log.y + log.height + 1)
    for (const section of [panel, page.locator('.lab')])
      assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth))
    if (decision === '确认应用') {
      const scrollable = await panel.evaluate((el) => {
        const bottom = el.scrollTop
        el.scrollTop = 0
        const moved = el.scrollTop < bottom
        el.scrollTop = bottom
        return moved
      })
      assert.ok(scrollable)
    }
    assert.match(await patch.innerText(), /O03 · 原文要求满额/)
    assert.match(await patch.innerText(), /O05 · 原文限制整个活动/)
    assert.equal(await score.innerText(), '3 / 5 笔符合预期')
    await button(decision).click()
    await patch.getByRole('status').waitFor()
    assert.equal(await score.innerText(), '3 / 5 笔符合预期')
  }
  await button('按当前画布重跑').click()
  await page.getByText('5 / 5 笔符合预期', { exact: true }).waitFor()
  const runs = await api('simulations?workflowId=' + saved.id)
  assert.equal(runs.length, 2)
  const [fixed, first] = await Promise.all(runs.map((r) => api('simulations/' + r.id)))
  assert.deepEqual(first.definitionSnapshot, broken().definition)
  assert.deepEqual(fixed.definitionSnapshot, c.template('reward').definition)
  for (const key of ['events', 'initialState', 'expected'])
    assert.deepEqual(first[key], fixed[key])
  assert.equal(fixed.state.inventory[0].remaining, 8)
  assert.deepEqual(
    fixed.state.actions
      .filter((a) => a.outcome === '已发放')
      .map((a) => a.userId)
      .sort(),
    ['U03', 'U04'],
  )
  assert.equal((await db.query('SELECT * FROM demo_actions')).length, 0)
  assert.deepEqual((await api('workflows/' + saved.id)).document, broken())
  assert.deepEqual(
    (await api('ai/calls')).map((c) => c.promptVersion),
    ['review-v1', 'review-v1'],
  )
})
test('预审拒绝其他流程报告和过期快照，模型建议有分歧时不产生错误提案', async (t) => {
  const { draft, api, ask, http, gateway } = await lab(t)
  const saved = await draft(broken())
  const sample = (await api('simulations/examples'))[0]
  const run = await api('simulations', {
    ...sample,
    workflowId: saved.id,
    definitionSnapshot: broken().definition,
    command: { mode: 'all' },
  })
  const session = await api('ai/sessions', { workflowId: saved.id })
  const other = await api('ai/sessions', { workflowId: (await draft()).id })
  const input = {
    instruction: c.rewardBrief,
    source: 'model',
    document: broken(),
    revision: 1,
    review: { runId: run.id },
  }
  const send = (s, x) => http('ai/sessions/' + s.id + '/messages', x)
  assert.equal((await send(other, input)).status, 404)
  assert.equal((await send(session, { ...input, document: c.template('reward') })).status, 409)
  await modelReplies(
    gateway,
    '{"findings":[]}',
    JSON.stringify({ findings: rewardFindings }),
    '{"findings":[]}',
  )
  const no = await ask(session, input)
  assert.equal(no.at(-1).patch, undefined)
  assert.match(no.map((e) => e.text).join(''), /存在分歧/)
  const review = (await ask(session, input)).at(-1)
  assert.deepEqual(review.patch.after, c.template('reward'))
  assert.equal(review.call.promptVersion, 'review-v1')
  const valid = await ask(session, {
    ...input,
    review: {},
    document: c.template('reward'),
  })
  assert.equal(valid.at(-1).patch, undefined)
  assert.equal(valid.at(-1).call.promptVersion, 'review-v1')
  assert.match(valid.map((e) => e.text).join(''), /不能代替逐单仿真/)
})
