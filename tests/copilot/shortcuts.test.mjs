import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts, lab, modelReplies } from './fixture.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })

async function assertSendRow(page, names) {
  await page.getByRole('separator', { name: '调整助手宽度' }).press('Home')
  const centers = []
  for (const name of [...names, '发送']) {
    const box = await button(page, name).boundingBox()
    assert.ok(box, name)
    centers.push(box.y + box.height / 2)
  }
  assert.ok(Math.max(...centers) - Math.min(...centers) < 3)
}

test('解释流程直接读取画布，保留输入并能按节点编号定位', async (t) => {
  const { draft, gateway, browser, api } = await lab(t)
  const saved = await draft()
  await modelReplies(gateway, '实付达标的会员可在 coupon 节点领取优惠券。')
  const page = await browser(saved.id)
  const input = page.getByLabel('给助手的指令')
  await input.fill('暂存这个问题')
  assert.equal(await button(page, '随机生成流程').count(), 0)
  await assertSendRow(page, ['检查流程', '解释流程'])
  await button(page, '解释流程').click()
  await page.getByText('实付达标的会员可在 coupon 节点领取优惠券。').waitFor()
  assert.equal(await input.inputValue(), '暂存这个问题')
  await page.getByText(/定位流程节点/).click()
  await page.getByRole('button', { name: /发放优惠券.*coupon/ }).click()
  await page.locator('.react-flow__node.selected[data-id="coupon"]').waitFor()
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.equal((await api('ai/calls')).length, 1)
})

// Return the requested example through the same model protocol used by the editor.
function example(instruction) {
  const name = Object.keys(contracts.templateNames).find((key) =>
    instruction.includes(contracts.templateNames[key]),
  )
  if (!name) return
  const graph = contracts.template(name).definition
  const config = (id) => graph.nodes.find((node) => node.id === id).config
  if (name === 'welcome')
    config('delay').duration = Number(instruction.match(/(\d+) 小时/)?.[1])
  if (name === 'reward')
    config('condition').when.rules[1].value =
      Number(instruction.match(/满 (\d+) 元/)?.[1]) * 100
  if (name === 'levels')
    config('premium').amountFen = Number(instruction.match(/(\d+) 元券/)?.[1]) * 100
  if (name === 'recall')
    config('dormant').when.rules[0].value = Number(instruction.match(/(\d+) 天/)?.[1])
  if (name === 'bundle') config('points').points = Number(instruction.match(/(\d+) 积分/)?.[1])
  return graph
}

function propose(request, frame) {
  const { instruction } = JSON.parse(request.messages.at(-1).content)
  const args = JSON.stringify({ edit: { kind: 'create', definition: example(instruction) } })
  const delta = { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] }
  frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
  return instruction
}

test('随机示例可更换、放弃和确认，一次撤销后回到空白，原文和输入不变', async (t) => {
  const { draft, gateway, browser, api } = await lab(t)
  const saved = await draft(contracts.emptyDocument(), '独立活动原文')
  const prompts = []
  await gateway((request, frame) => {
    prompts.push(propose(request, frame))
  })
  const page = await browser(saved.id)
  const input = page.getByLabel('给助手的指令')
  await input.fill('尚未发送')
  const random = button(page, '随机生成流程')
  assert.equal(await button(page, '检查流程').count(), 0)
  assert.equal(await button(page, '解释流程').count(), 0)
  await assertSendRow(page, ['随机生成流程'])
  await random.click()
  const preview = page.getByRole('group', { name: '提案预览' })
  await preview.waitFor()
  assert.ok(await random.isDisabled())
  assert.ok(await button(page, '撤销').isDisabled())
  await button(page, '换一个').click()
  await page.getByRole('log').locator('article').nth(1).getByText('确认应用').waitFor()
  assert.equal(prompts.length, 2)
  assert.notEqual(prompts[0], prompts[1])
  assert.equal(await button(page, '确认应用').count(), 1)
  await button(page, '放弃').click()
  await preview.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.nodeCard').count(), 0)
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  await random.click()
  await preview.waitFor()
  await button(page, '确认应用').click()
  await preview.waitFor({ state: 'hidden' })
  assert.ok(await page.locator('.nodeCard').count())
  assert.equal(await random.count(), 0)
  assert.ok(await button(page, '检查流程').isVisible())
  assert.equal(await input.inputValue(), '尚未发送')
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  await button(page, '撤销').click()
  await random.waitFor()
  assert.equal(await page.locator('.nodeCard').count(), 0)
})

test('随机生成期间添加的节点不会被迟到的预览或应用覆盖', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  const saved = await draft(contracts.emptyDocument())
  const pending = Promise.withResolvers()
  await gateway(async (request, frame) => {
    await pending.promise
    propose(request, frame)
  })
  const page = await browser(saved.id)
  await button(page, '随机生成流程').click()
  await button(page, '停止').waitFor()
  try {
    await button(page, '用户注册').click()
  } finally {
    pending.resolve()
  }
  await button(page, '停止').waitFor({ state: 'hidden' })
  await button(page, '解释流程').waitFor()
  assert.equal(await button(page, '确认应用').count(), 0)
  assert.equal(await button(page, '换一个').count(), 0)
  assert.equal(await button(page, '随机生成流程').count(), 0)
  assert.equal(await page.getByRole('group', { name: '提案预览' }).count(), 0)
  assert.equal(await page.locator('.nodeCard').count(), 1)
  assert.match(await page.locator('.nodeCard').innerText(), /用户注册/)
})

test('随机生成失败后手工添加节点，旧请求不能再用于新画布', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  const saved = await draft(contracts.emptyDocument())
  await gateway((_, __, res) => res.end())
  const page = await browser(saved.id)
  await button(page, '随机生成流程').click()
  const retry = button(page, '重新生成')
  await retry.waitFor()
  await button(page, '用户注册').click()
  if (!(await page.getByLabel('给助手的指令').isVisible()))
    await button(page, '编排助手').click()
  await button(page, '解释流程').waitFor()
  assert.equal(await button(page, '随机生成流程').count(), 0)
  assert.ok(!(await retry.isVisible()) || (await retry.isDisabled()))
  assert.equal(await page.locator('.nodeCard').count(), 1)
})
