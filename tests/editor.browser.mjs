import test from 'node:test'
import { readFile } from 'node:fs/promises'
import contracts from '../packages/contracts/dist/index.js'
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
        await p.goto(new URL('/#/login', base).href)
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
test('E01 从空白连接新人转化两条分支，单步仿真两人、重开及修复失效变量', async (t) => {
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
    await click('编排助手')
    await click('检查流程')
    await p.getByText('基础检查通过').last().waitFor()
    await click('关闭助手')
    await click('仿真预检')
    await click('单步')
    await p.locator('.labSteps button').waitFor()
    assert.equal(await p.locator('.labSteps button').count(), 1)
    assert.equal(await p.locator('.inTrail').count(), 1)
    await click('下一时刻')
    await p.getByText(/等待至 12\/19/).waitFor()
    const time = p.getByLabel('推进至上海时间')
    await time.fill('2026-12-19T09:59:59')
    await click('推进至')
    await p
      .locator('.labStatus')
      .getByText(/上海时间 .*09:59:59/)
      .waitFor()
    assert.equal(await p.locator('.labSteps').getByText('查询订单信息').count(), 0)
    await click('运行至结束')
    await p.getByText('2 / 2 笔符合预期').waitFor()
    const rows = p.locator('button.labRow')
    assert.match(await rows.nth(0).innerText(), /100 分/)
    assert.match(await rows.nth(1).innerText(), /1 条短信/)
    await rows.nth(1).click()
    await p.locator('.labSteps button').filter({ hasText: '发送短信' }).click()
    await p
      .locator('.labDetails')
      .getByText(/您有一张优惠券待使用/)
      .first()
      .waitFor()
    await click('关闭仿真')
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
    const report = p.getByRole('region', { name: '流程检查报告' }).last()
    await report.getByText('1 个错误').waitFor()
    await report.getByText('等待时长不符合要求').waitFor()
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
    await click('编排助手')
    await click('检查流程')
    await p
      .locator('.finding')
      .filter({ hasText: '上游变量不可用 · copy.text' })
      .getByRole('button', { name: '修改配置' })
      .click()
    await p.getByLabel('短信内容').fill('请使用新人券')
    await card('condition').click()
    await p
      .locator('.inspector label')
      .filter({ hasText: '否' })
      .locator('select')
      .selectOption('sms')
    await click('编排助手')
    await click('检查流程')
    await p.getByText('基础检查通过').last().waitFor()
    await click('关闭助手')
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

test('T02、E06、E08 模板隔离、布局回显、JSON 往返与整批撤销', async (t) => {
  await editorTest(t, async ({ p, click, card, detail }) => {
    const start = async (title) => {
      await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
      await p.locator('#title').fill(title)
      await click('保存并编排')
      await card('coupon').waitFor()
    }
    const back = async () => {
      await click('返回工作台')
      await p.locator('.examples').waitFor()
    }
    const reopen = async (title) => {
      await p.locator('.draftRow').filter({ hasText: title }).locator('.editGraph').click()
      await card('coupon').waitFor()
    }
    const amount = async () => {
      await card('coupon').click()
      return p.getByLabel('券面额（元）')
    }
    await start('独立副本')
    await (await amount()).fill('35')
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    await back()
    await start('会员满额礼')
    assert.equal(await (await amount()).inputValue(), '20')
    await click('自动布局')
    await p.getByText('已自动布局').waitFor()
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    const saved = (await detail()).document
    await back()
    await reopen('独立副本')
    assert.equal(await (await amount()).inputValue(), '35')
    await back()
    await reopen('会员满额礼')
    await p.locator('.react-flow__minimap-node').first().waitFor()
    assert.equal(await p.locator('.react-flow__minimap-node').count(), 6)
    assert.equal(await p.getByLabel('条件变量').first().inputValue(), 'user.isMember')
    assert.equal(await p.getByLabel('条件变量').last().inputValue(), 'paid.paidAmountFen')
    assert.equal(await p.getByLabel('判断值').last().inputValue(), '100')
    assert.equal(await p.getByLabel('比较方式').last().inputValue(), 'gte')
    assert.equal(await (await amount()).inputValue(), '20')
    assert.equal(await p.getByLabel('限领规则').inputValue(), 'campaign')
    const simulate = async () => {
      await click('仿真预检')
      const response = p.waitForResponse(
        (r) => r.url().endsWith('/api/simulations') && r.request().method() === 'POST',
      )
      await click('确认并运行')
      const run = await (await response).json()
      await p.getByText('5 / 5 笔符合预期', { exact: true }).waitFor()
      assert.deepEqual(
        run.assertions.filter((a) => a.actual.couponsFen.length).map((a) => a.actual.orderId),
        ['O03', 'O04'],
      )
      await click('关闭仿真')
      return run
    }
    const baseline = await simulate()
    const got = p.waitForEvent('download')
    await click('导出')
    const file = await (await got).path()
    const json = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(json.definition, saved.definition)
    assert.deepEqual(json.layout, saved.layout)
    assert.deepEqual(Object.keys(json).sort(), ['definition', 'layout', 'viewport'])
    await back()
    await click('新建草稿')
    await p.locator('#title').fill('导入测试')
    await click('保存并编排')
    const input = p.getByLabel('选择流程文件')
    const upload = async (file) => {
      const chooser = p.waitForEvent('filechooser')
      await click('导入')
      await (await chooser).setFiles(file)
    }
    await upload(file)
    await p.getByText('预览画布变更').waitFor()
    assert.equal(await card('coupon').count(), 0)
    await click('应用到画布')
    await card('coupon').waitFor()
    await click('撤销')
    await p.getByText('从一个触发节点开始').waitFor()
    await click('重做')
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    const imported = await detail()
    assert.deepEqual(imported.document.definition, saved.definition)
    assert.deepEqual(imported.document.layout, saved.layout)
    const roundTrip = await simulate()
    assert.notEqual(baseline.id, roundTrip.id)
    assert.deepEqual(roundTrip.state, baseline.state)
    // Check the serialized predicate and campaign limit against the five reference orders.
    // This independent assertion has no runtime, queue or business ledger.
    const sample = JSON.parse(
      await readFile(new URL('../fixtures/five-orders.json', import.meta.url), 'utf8'),
    )
    for (const { definition: g } of [saved, imported.document]) {
      const issued = new Set()
      const results = {}
      const yes = g.edges.find((e) => e.source === 'condition' && e.sourcePort === 'yes')
      const action = g.nodes.find((n) => n.id === yes.target)
      assert.equal(action.type, 'coupon')
      assert.equal(action.config.limit, 'campaign')
      const { when } = g.nodes.find((n) => n.id === 'condition').config
      for (const event of sample.events) {
        const user = sample.users.find((u) => u.userId === event.userId)
        const eligible = contracts.matches(when, {
          'user.isMember': user.isMember,
          'paid.paidAmountFen': event.paidAmountFen,
        })
        results[event.orderId] = Number(eligible && !issued.has(user.userId))
        if (eligible) issued.add(user.userId)
      }
      assert.deepEqual(results, sample.expected.correct.newCouponsByOrder)
    }
    assert.equal(imported.title, '导入测试')
    for (const change of [
      (d) => (d.definition.schemaVersion = 99),
      (d) => (d.definition.nodes[0].type = 'unsupported'),
    ]) {
      const invalid = structuredClone(json)
      change(invalid)
      await input.setInputFiles({
        name: 'bad.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(invalid)),
      })
      await p.getByText(/导入失败/).waitFor()
      assert.equal(await p.locator('.react-flow__node').count(), 6)
      assert.equal(await p.locator('dialog').count(), 0)
    }
    await click('使用模板')
    await click('新用户注册转化')
    await click('应用到画布')
    await card('sms').waitFor()
    await click('撤销')
    await card('paid').waitFor()
    assert.equal(await p.locator('.react-flow__node').count(), 6)
  })
})

test('同一草稿旧修订显示两侧差异并另存画布，原修订不变', async (t) => {
  await editorTest(t, async ({ p, ctx, click, card, detail, base }) => {
    await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
    await click('保存并编排')
    await card('coupon').click()
    const initial = await detail()
    const second = await ctx.newPage()
    await second.goto(p.url())
    await second.locator('.react-flow__node[data-id="coupon"]').click()
    await second.getByLabel('券面额（元）').fill('50')
    await second.getByRole('button', { name: '保存', exact: true }).click()
    await second.getByText('修订 2 · 已保存').waitFor()
    await p.getByLabel('券面额（元）').fill('15')
    await click('保存')
    const dialog = p.getByRole('dialog', { name: '草稿修订冲突' })
    await dialog.getByText('最新修订 2').waitFor()
    const row = dialog.locator('tr').filter({ hasText: 'coupon · 券面额' })
    assert.deepEqual(await row.locator('td').allTextContents(), ['¥50', '¥15'])
    await click('继续编辑')
    assert.equal(await p.getByLabel('券面额（元）').inputValue(), '15')
    await click('保存')
    await click('另存为副本')
    await p.getByRole('heading', { name: '会员满额礼（副本）' }).waitFor()
    const copy = await detail()
    const latest = await (await ctx.request.get(base + '/workflows/' + initial.id)).json()
    assert.notEqual(copy.id, latest.id)
    assert.equal(copy.revision, 1)
    assert.equal(latest.revision, 2)
    assert.equal(
      latest.document.definition.nodes.find((n) => n.id === 'coupon').config.amountFen,
      5000,
    )
    assert.equal(
      copy.document.definition.nodes.find((n) => n.id === 'coupon').config.amountFen,
      1500,
    )
    await second.close()
  })
})

test('T03–T05 从两笔偏差定位画布并重跑，刷新后只读回放不产生写请求', async (t) => {
  await editorTest(t, async ({ p, click, card, ctx, base, detail }) => {
    await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
    await click('保存并编排')
    await p.getByLabel('比较方式').last().selectOption('gt')
    await card('coupon').click()
    await p.getByLabel('限领规则').selectOption('day')
    await click('编排助手')
    await click('检查流程')
    await p.getByText('基础检查通过').last().waitFor()
    await click('关闭助手')
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    const wrong = (await detail()).document.definition
    assert.equal(
      wrong.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator,
      'gt',
    )
    assert.equal(wrong.nodes.find((n) => n.type === 'coupon').config.limit, 'day')
    await click('仿真预检')
    await click('编辑用例')
    const json = p.getByLabel('仿真用例 JSON')
    const original = await json.inputValue()
    await json.fill('{')
    await click('使用此用例')
    await p.getByText('请检查 JSON 格式').waitFor()
    await json.fill(original)
    await click('使用此用例')
    await click('确认并运行')
    const status = p.locator('.labStatus')
    await status.getByText('3 / 5 笔符合预期', { exact: true }).waitFor()
    const lastRow = await p.locator('button.labRow').last().boundingBox()
    assert(lastRow && lastRow.y + lastRow.height <= p.viewportSize().height)
    const row = (id) => p.locator('button.labRow').filter({ hasText: id })
    await row('O03').click()
    assert.equal(await p.getByLabel('比较方式').last().inputValue(), 'gt')
    await p.getByLabel('比较方式').last().selectOption('gte')
    await row('O05').click()
    assert.equal(await p.getByLabel('限领规则').inputValue(), 'day')
    await p.getByLabel('限领规则').selectOption('campaign')
    await click('按当前画布重跑')
    await status.getByText('5 / 5 笔符合预期', { exact: true }).waitFor()
    assert.match(await status.innerText(), /上轮 3 \/ 5/)
    assert.match(await status.innerText(), /剩余 8 张/)
    await click('保存')
    await p.getByText('修订 3 · 已保存').waitFor()
    const workflow = await detail()
    wrong.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gte'
    wrong.nodes.find((n) => n.type === 'coupon').config.limit = 'campaign'
    assert.deepEqual(workflow.document.definition, wrong)
    const url = base + '/simulations?workflowId=' + workflow.id
    const reports = await (await ctx.request.get(url)).json()
    assert.equal(reports.length, 2)
    await p.reload()
    await click('仿真预检')
    const writes = []
    p.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/simulations')) writes.push(r.url())
    })
    await p.getByLabel('历史报告').selectOption(reports[1].id)
    await p.getByText('只读回放').waitFor()
    await row('O03').click()
    await click('回放上一步')
    await click('回放下一步')
    assert.equal(await p.getByLabel('比较方式').last().inputValue(), 'gte')
    assert.match(await p.locator('.labDetails pre').first().innerText(), /"gt"/)
    await p.setViewportSize({ width: 390, height: 844 })
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert(await p.locator('.lab').evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.deepEqual(writes, [])
    assert.deepEqual(await (await ctx.request.get(url)).json(), reports)
  })
})
test('工作台和画布提供相同的五个模板，组合权益默认预检一次发券、赠分和通知', async (t) => {
  await editorTest(t, async ({ p, click, detail }) => {
    const titles = [
      '新用户注册转化',
      '会员满额礼',
      '会员分层营销',
      '沉睡用户召回',
      '组合权益发放',
    ]
    assert.deepEqual(await p.locator('.examples strong').allTextContents(), titles)
    for (const width of [1280, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      const cards = await p.locator('.examples button').evaluateAll((items) =>
        items.map((item) => ({
          y: item.offsetTop,
          overflow: item.scrollWidth > item.clientWidth,
        })),
      )
      assert.ok(cards.every((item) => item.y === cards[0].y && !item.overflow))
    }
    await p.locator('.examples button').filter({ hasText: '组合权益发放' }).click()
    await click('保存并编排')
    await click('使用模板')
    assert.deepEqual(await p.locator('.templateList button').allTextContents(), titles)
    await p.getByRole('dialog').getByRole('button', { name: '关闭' }).click()
    await click('仿真预检')
    await click('确认并运行')
    await p.getByText('1 / 1 笔符合预期').waitFor()
    const result = p.locator('button.labRow > span').nth(2)
    assert.equal(await result.innerText(), '¥20 券、100 分、1 条短信')
    await click('按当前画布重跑')
    await p.getByText('上轮 1 / 1 笔符合预期').waitFor()
    await p.getByText(/发券 1 张 .*剩余 9 张/).waitFor()
    assert.equal((await detail()).revision, 1)
  })
})
test('W05、W07 工作台打开分层和召回模板，查看两次用户查询', async (t) => {
  await editorTest(t, async ({ p, click }) => {
    await p.setViewportSize({ width: 1280, height: 800 })
    for (const [label, count] of [
      ['会员分层营销', 5],
      ['沉睡用户召回', 3],
    ]) {
      await p.locator('.examples button').filter({ hasText: label }).click()
      await click('保存并编排')
      if (label === '会员分层营销') {
        await p.locator('.react-flow__node[data-id="standard"]').waitFor()
        const boxes = await p
          .locator('.react-flow__node, .react-flow__minimap')
          .evaluateAll((items) =>
            items.map((item) => ({
              id: item.dataset.id ?? '缩略图',
              ...item.getBoundingClientRect().toJSON(),
            })),
          )
        for (const [i, a] of boxes.entries())
          for (const b of boxes.slice(i + 1))
            assert.ok(
              a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top,
              a.id + ' 和 ' + b.id + ' 应互不遮挡',
            )
      }
      await click('仿真预检')
      await click('确认并运行')
      await p.getByText(count + ' / ' + count + ' 笔符合预期').waitFor()
      if (label === '会员分层营销') {
        const results = p.locator('button.labRow > span:nth-child(3)')
        assert.deepEqual(await results.allInnerTexts(), [
          '¥10 券',
          '¥50 券',
          '¥50 券',
          '¥100 券',
          '无奖励',
        ])
      } else {
        await p.locator('button.labRow').filter({ hasText: 'M-U03' }).click()
        assert.equal(
          await p.locator('.labSteps button').filter({ hasText: '查询用户信息' }).count(),
          2,
        )
        await p.locator('.labSteps').getByText('召回成功').waitFor()
      }
      await click('返回工作台')
    }
  })
})

test('W03 刷新后从历史续跑，结束后推进一天不重复触达', async (t) => {
  await editorTest(t, async ({ p, click, ctx, base, detail }) => {
    await p.locator('.examples button').filter({ hasText: '新用户注册转化' }).click()
    await click('保存并编排')
    await click('仿真预检')
    await click('下一时刻')
    await p
      .locator('.labStatus')
      .getByText(/等待至/)
      .waitFor()
    const workflow = await detail()
    const [r] = await (
      await ctx.request.get(base + '/simulations?workflowId=' + workflow.id)
    ).json()
    assert.equal(r.done, false)
    const get = async () => await (await ctx.request.get(base + '/simulations/' + r.id)).json()
    const started = await get()
    assert.equal(started.state.steps.length, 6)
    await p.reload()
    await click('仿真预检')
    await p.getByLabel('历史报告').selectOption(r.id)
    await p
      .locator('.labStatus')
      .getByText(/等待至/)
      .waitFor()
    const time = p.getByLabel('推进至上海时间')
    await time.fill('2026-12-15T12:00:00')
    assert(await p.getByRole('button', { name: '推进至', exact: true }).isDisabled())
    await click('运行至结束')
    await p.getByText('2 / 2 笔符合预期', { exact: true }).waitFor()
    const done = await get()
    assert.deepEqual(done.state.steps.slice(0, 6), started.state.steps)
    assert.equal(done.state.actions.filter((a) => a.kind === 'sms').length, 1)
    await time.fill('2026-12-20T10:00:00')
    await click('推进至')
    await p
      .locator('.labStatus')
      .getByText(/上海时间 12\/20/)
      .waitFor()
    const later = await get()
    assert.equal(later.state.now - done.state.now, 86400000)
    assert.deepEqual(later.state.actions, done.state.actions)
    assert.deepEqual(later.state.steps, done.state.steps)
    assert.deepEqual(later.assertions, done.assertions)
    await p.getByLabel('历史报告').selectOption(r.id)
    await p.getByText('只读回放').waitFor()
    assert.equal(await time.count(), 0)
  })
})
