import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'

async function editorTest(t, run) {
  await withHttp(
    t,
    async ({ base, cfg }) => {
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      const errors = []
      try {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        ctx.setDefaultTimeout(5500)
        ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
        const p = await ctx.newPage()
        await p.goto(new URL('/', base).href)
        await p.locator('#email').fill('operator-a@flowpilot.test')
        await p.locator('#password').fill(cfg.DEMO_PASSWORD)
        await p.getByRole('button', { name: '登录', exact: true }).click()
        await p.locator('.examples').waitFor()
        const click = (name) => p.getByRole('button', { name, exact: true }).click()
        const card = (id) => p.locator('.react-flow__node[data-id="' + id + '"]')
        const detail = async () =>
          (await ctx.request.get(base + new URL(p.url()).hash.slice(1))).json()
        await run({ p, ctx, base, click, card, detail })
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
}
test('从空白逐步连接新人转化两条分支，校验字段、重开及修复失效变量', async (t) => {
  await editorTest(t, async ({ p, click, card, detail }) => {
    await click('新建草稿')
    await p.locator('#title').fill('手工新人转化')
    await click('保存草稿')
    await click('编排流程')
    await p.locator('.palette').waitFor()
    assert.equal(await p.locator('.palette section button').count(), 14)
    for (const name of [
      '用户注册',
      '发放优惠券',
      '延时等待',
      '查询订单信息',
      '条件判断',
      '赠送积分',
      '流程结束',
    ])
      await click(name)
    await card('condition').click()
    assert.equal(await p.getByLabel('条件变量').inputValue(), 'orders.hasPaid')
    assert.equal(await p.getByLabel('判断值').inputValue(), 'true')
    await click('文案生成')
    await click('发送短信')
    await p.getByLabel('短信内容').fill('')
    await p.getByLabel('插入上游变量').selectOption('copy.text')
    await click('流程结束')
    await click('校验')
    await p.getByText('校验通过').waitFor()
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    await p.reload()
    await card('condition').waitFor()
    const {
      document: { definition: g },
    } = await detail()
    assert.equal(g.nodes.length, 10)
    assert.equal(g.edges.length, 9)
    assert.deepEqual(
      g.edges.filter((e) => e.source === 'condition').map((e) => [e.sourcePort, e.target]),
      [
        ['yes', 'points'],
        ['no', 'copy'],
      ],
    )
    assert.equal(g.nodes.find((n) => n.id === 'sms').config.message, '{{copy.text}}')
    assert.deepEqual(g.nodes.find((n) => n.id === 'delay').config, {
      duration: 72,
      unit: 'hours',
    })
    await card('delay').click()
    await p.getByLabel('等待时长').fill('-3')
    await p.getByText('等待时长不符合要求').waitFor()
    await click('保存')
    await p.getByText('发现 1 个问题').waitFor()
    assert.equal((await detail()).revision, 2)
    await card('delay').click()
    await p.getByLabel('等待时长').fill('72')
    await p.getByLabel('下一步').selectOption('')
    const start = await card('delay').locator('.source').boundingBox()
    const end = await card('orders').locator('.target').boundingBox()
    await p.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await p.mouse.down()
    await p.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 })
    await p.mouse.up()
    assert.equal(await p.getByLabel('下一步').inputValue(), 'orders')
    await card('coupon').click()
    await p.getByLabel('优惠券模板').fill(' ')
    await p.getByText('优惠券模板不符合要求').waitFor()
    await p.getByLabel('优惠券模板').fill('新人券')
    await card('copy').click()
    await click('删除节点')
    await p.locator('.studioTools button').filter({ hasText: '校验' }).click()
    await p.getByText('上游变量不可用 · copy.text').click()
    await p.getByLabel('短信内容').fill('请使用新人券')
    await card('condition').click()
    await p
      .locator('.inspector label')
      .filter({ hasText: '否' })
      .locator('select')
      .selectOption('sms')
    await click('校验')
    await p.getByText('校验通过').waitFor()
    await p.setViewportSize({ width: 390, height: 844 })
    await click('节点库')
    await p.getByLabel('搜索节点').fill('积分')
    assert.equal(await p.locator('.palette section button').count(), 1)
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  })
})

test('E05 移动、连续改面额、删除可逐步还原，自动布局只记一步', async (t) => {
  await editorTest(t, async ({ p, click, card, detail }) => {
    await click('新建草稿')
    await p.locator('#title').fill('撤销与重做')
    await click('保存草稿')
    await click('编排流程')
    for (const n of ['订单支付成功', '条件判断', '发放优惠券', '流程结束']) await click(n)
    await card('condition').click()
    await p.getByLabel('条件变量').selectOption('paid.paidAmountFen')
    await p.getByLabel('比较方式').selectOption('gte')
    await p.getByLabel('判断值').fill('abc')
    await p.locator('.problem').filter({ hasText: '不符合要求' }).waitFor()
    await p.getByLabel('判断值').fill('100')
    await click('流程结束')
    let revision = 1
    async function saved() {
      await click('保存')
      await p.getByText('修订 ' + ++revision + ' · 已保存').waitFor()
      const { definition, layout } = (await detail()).document
      return { definition, layout }
    }
    const original = await saved()
    const box = await card('condition').boundingBox()
    await p.mouse.move(box.x + 50, box.y + 20)
    await p.mouse.down()
    await p.mouse.move(box.x + 160, box.y + 30, { steps: 12 })
    await p.mouse.up()
    const moved = await saved()
    assert.notDeepEqual(moved.layout.condition, original.layout.condition)
    await card('coupon').click()
    const amount = p.getByLabel('券面额（元）')
    await amount.fill('')
    await amount.pressSequentially('12.34')
    const changed = await saved()
    assert.equal(changed.definition.nodes.find((n) => n.id === 'coupon').config.amountFen, 1234)
    await click('删除节点')
    const removed = await saved()
    assert.equal(removed.definition.edges.length, 2)
    for (const expected of [changed, moved, original]) {
      await click('撤销')
      assert.deepEqual(await saved(), expected)
    }
    for (const expected of [moved, changed, removed]) {
      await click('重做')
      assert.deepEqual(await saved(), expected)
    }
    await click('撤销')
    await click('自动布局')
    await p.getByText('已自动布局').waitFor()
    const arranged = await saved()
    assert.deepEqual(arranged.definition, changed.definition)
    assert.notDeepEqual(arranged.layout, changed.layout)
    await p.keyboard.press('Control+z')
    assert.deepEqual(await saved(), changed)
    await p.keyboard.press('Control+Shift+z')
    assert.deepEqual(await saved(), arranged)
  })
})
