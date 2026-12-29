import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts, lab, send } from './fixture.mjs'

test('PC 拒绝提案后两次询问天气，流程咨询拦截误改并可按原问题重试', async (t) => {
  const { api, browser, draft, gateway } = await lab(t)
  const saved = await draft(contracts.template('recall'))
  const requests = []
  const edit = '把 dormant 未登录天数改为90天'
  const question = '这个流程有什么问题？'
  const answer = '提醒发出后要等待七天，建议核对回访时间。'
  const preamble = '已替你改为九十天。'
  await gateway((body, frame) => {
    requests.push(body)
    if (requests.length === 3)
      return frame({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] })
    if (requests.length === 2) frame({ choices: [{ delta: { content: preamble } }] })
    const update = {
      nodeId: 'dormant',
      field: 'when.rules.0.value',
      value: 90,
      reason: '调整沉睡天数',
    }
    const args = JSON.stringify({ edit: { kind: 'configure', updates: [update] } })
    const delta = { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] }
    frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
  })

  const page = await browser(saved.id)
  const turns = page.getByRole('log').locator('article')
  await send(page, edit)
  await turns.first().getByRole('button', { name: '拒绝', exact: true }).click()
  await turns
    .first()
    .getByText(/已拒绝，未修改画布/)
    .waitFor()
  for (const index of [1, 2]) {
    await send(page, '今天天气怎么样？')
    const turn = turns.nth(index)
    await turn.locator('.aiTrace').waitFor()
    assert.equal(requests.length, 1)
    assert.match(await turn.innerText(), /未调用模型/)
    assert.match(await turn.innerText(), /已完成/)
    const reply = await turn.locator('.aiAnswer').innerText()
    assert.match(reply, /天气/)
    assert.match(reply, /无法|不能|不支持|没有|不具备|暂不/)
    assert.match(reply, /流程|编排|活动|画布/)
    assert.doesNotMatch(reply, /dormant|returned|请指定/)
    assert.equal(await turn.locator('.aiProposal, .aiFailure').count(), 0)
  }

  await send(page, question)
  const blocked = turns.nth(3)
  const warning = blocked.getByRole('alert')
  await warning.waitFor()
  assert.match(await warning.innerText(), /操作|修改|工具|提案|只读|请求/)
  assert.doesNotMatch(await blocked.innerText(), /dormant|returned|请指定|已替你改为九十天/)
  assert.equal(await blocked.locator('.aiProposal, .aiAnswer').count(), 0)
  assert.equal(requests.length, 2)
  await blocked.getByRole('button', { name: '重新生成' }).click()
  await turns.nth(4).getByText(answer, { exact: true }).waitFor()
  assert.equal(requests.length, 3)
  for (const request of requests.slice(1)) {
    assert.equal(request.tools?.length ?? 0, 0)
    assert.equal(JSON.parse(request.messages.at(-1).content).instruction, question)
    const history = JSON.stringify(request.messages.slice(1, -1))
    for (const excluded of [edit, '今天天气怎么样', preamble]) {
      assert.ok(!history.includes(excluded))
    }
  }
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  assert.equal(await page.getByRole('button', { name: '确认应用' }).count(), 0)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})
