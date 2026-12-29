import test from 'node:test'
import { readFile } from 'node:fs/promises'
import contracts from '../packages/contracts/dist/index.js'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'

// Test fixtures only. These historic expectations stay fixed as the editor changes
// the live workflow, including when the imported document has no description.
const historicalBriefs = {
  reward: contracts.rewardBrief,
  welcome: '注册即发 20 元券，72 小时后查新订单，已支付则赠送 100 积分，否则发送一条短信',
  bundle:
    '手动发放一张 20 元优惠券，每人活动期间限领一次。仅在发券成功后，给同一用户赠送 100 积分，再发送一条模拟短信。',
  levels:
    '非会员不发券。LV5 及以上会员发 100 元券，LV3 至 LV4 发 50 元券，其他会员发 10 元券。每人只发一张。',
  recall: '超过 30 天未登录才发送模拟提醒。7 天后重查登录状态，判断是否召回成功。',
}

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
        const lab = p.getByRole('region', { name: '活动预演' })
        const scene = (name) =>
          lab.locator('.rhResult').filter({ has: p.getByText(name, { exact: true }) })
        const history = async (key) => {
          const definition = contracts.template(key).definition
          const brief = historicalBriefs[key]
          const { count, angles } = contracts.recommendScenes(brief, definition)
          const { scenes } = contracts.generateScenes(brief, definition, {
            mode: 'new',
            count,
            angles,
            focus: '',
          })
          const saved = await ctx.request.post(base + '/rehearsals/sets', {
            headers: { 'X-FlowPilot': 'web' },
            data: {
              workflowId: (await detail()).id,
              requestId: crypto.randomUUID(),
              sourceDefinition: definition,
              name: contracts.templateNames[key] + ' · 已确认的历史场景',
              brief: '',
              scenes,
            },
          })
          assert.equal(saved.status(), 201, await saved.text())
          await click('历史场景')
          await click('使用这组场景')
          await lab.getByLabel('全选场景').waitFor()
        }
        // The first request may finish only a part of the batch. Read the saved run
        // once the UI has processed all automatic continuations.
        const rehearse = async (button) => {
          const [response] = await Promise.all([
            p.waitForResponse(
              (r) => r.url() === base + '/rehearsals/runs' && r.request().method() === 'POST',
            ),
            button
              ? click(button)
              : lab.getByRole('button', { name: /^执行用例（\d+）$/ }).click(),
          ])
          assert.equal(response.status(), 201)
          const { id } = await response.json()
          await lab.getByText('预演结果', { exact: true }).waitFor()
          await lab.and(p.locator('[aria-busy=false]')).waitFor()
          return (await ctx.request.get(base + '/rehearsals/runs/' + id)).json()
        }
        const debug = async (name) => {
          await history('welcome')
          await lab.getByLabel('全选场景').uncheck()
          await lab.getByLabel('选择 ' + name, { exact: true }).check()
          await click('更多操作')
          return rehearse('高级调试')
        }
        await run({ p, ctx, base, click, card, detail, lab, scene, rehearse, debug, history })
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
}
test('E01 从空白连接新人转化两条分支，单步调试与整组预演、重开及修复失效变量', async (t) => {
  await editorTest(t, async ({ p, click, card, detail, lab, scene, debug, rehearse }) => {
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
    await click('活动预演')
    await lab.getByText('根据当前流程生成用例').waitFor()
    assert.equal(await lab.getByLabel('活动规则原文').count(), 0)
    const initial = await debug('到期同刻支付')
    assert.equal(initial.scope, 'debug')
    assert.equal(initial.results[0].state.steps.length, 1)
    assert.equal(await p.locator('.inTrail').count(), 1)
    await click('单步')
    await lab.getByText(/节点轨迹（2 步）/).waitFor()
    await click('下一时刻')
    await lab.getByText(/节点轨迹（3 步）/).waitFor()
    await lab.getByText(/下一事件 .*12\/19 10:00:00/).waitFor()
    await lab.getByRole('button', { name: /延时等待/ }).click()
    const delay = JSON.parse(await lab.locator('pre:visible').innerText())
    assert.equal(delay.输入输出.wake, Date.parse('2026-12-19T10:00:00+08:00'))
    const time = lab.getByLabel('目标时间（北京时间）')
    await time.fill('2026-12-19T09:59:59')
    await click('推进至')
    await lab.getByText(/虚拟时钟 .*09:59:59/).waitFor()
    assert.equal(await lab.getByRole('button', { name: /查询订单信息/ }).count(), 0)
    await click('运行至结束')
    await lab.getByText('1 / 1 个场景符合预期').waitFor()
    assert.match(await scene('到期同刻支付').locator('.rhActual').innerText(), /.*100 积分/)
    const full = await rehearse('全部重新预演')
    assert.equal(full.setVersionId, initial.setVersionId)
    await lab.getByText('5 / 5 个场景符合预期').waitFor()
    assert.match(await scene('到期前一秒支付').locator('.rhActual').innerText(), /.*100 积分/)
    assert.match(await scene('到期后一秒支付').locator('.rhActual').innerText(), /.*1 条短信/)
    const unpaid = scene('始终未支付')
    await unpaid.getByRole('button', { name: '详情', exact: true }).click()
    await unpaid.getByRole('button', { name: /发送短信/ }).click()
    assert.match(await unpaid.locator('pre:visible').innerText(), /您有一张优惠券待使用/)
    await click('关闭活动预演')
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
    await p.setViewportSize({ width: 1280, height: 800 })
    await p.getByLabel('搜索节点').fill('积分')
    assert.equal(await p.locator('.palette section button').count(), 1)
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  })
})

async function moveNode(page, node) {
  const box = await node.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 110, y + 10, { steps: 12 })
  await page.mouse.up()
}

test('E05 画布无自动布局，手动移动、连续改面额、删除可逐步还原', async (t) => {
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
    assert.equal(await p.getByRole('button', { name: '自动布局' }).count(), 0)
    await moveNode(p, card('condition'))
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
    await p.keyboard.press('Control+z')
    assert.deepEqual(await saved(), changed)
    await p.keyboard.press('Control+Shift+z')
    assert.deepEqual(await saved(), removed)
  })
})

test('T02、E06、E08 模板隔离、布局回显、JSON 往返与整批撤销', async (t) => {
  await editorTest(t, async ({ p, click, card, detail, lab, rehearse, history }) => {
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
    const original = (await detail()).document
    await moveNode(p, card('condition'))
    await click('保存')
    await p.getByText('修订 2 · 已保存').waitFor()
    const { document: saved } = await detail()
    assert.notDeepEqual(saved.layout.condition, original.layout.condition)
    assert.deepEqual(saved.definition, original.definition)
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
      await click('活动预演')
      await history('reward')
      await lab.getByText('选中 6 个场景，共 8 笔事件').waitFor()
      const run = await rehearse()
      assert.equal(run.summary.passed, 6)
      const issued = run.results.map((r) => [
        run.set.scenes.find((s) => s.id === r.sceneId).name,
        r.assertions.map((a) => a.actual.couponsFen),
      ])
      assert.deepEqual(Object.fromEntries(issued), {
        非会员满额: [[]],
        差一分: [[]],
        恰好满额: [[2000]],
        多一分: [[2000]],
        次日复购: [[2000], []],
        只剩一张券: [[2000], []],
      })
      await click('关闭活动预演')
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
    assert.deepEqual(roundTrip.results, baseline.results)
    assert.equal((await detail()).brief, '')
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
    await click('活动预演')
    await click('历史场景')
    await click('使用这组场景')
    await lab.getByText(/6 个场景与当前触发方式不兼容/).waitFor()
    assert.ok(await lab.getByRole('button', { name: /^执行用例/ }).isDisabled())
    await click('关闭活动预演')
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

test('会员满额礼预演、切换分支和复测期间，五条连线始终可见', async (t) => {
  await editorTest(t, async ({ p, click, card, scene, history, rehearse, detail }) => {
    await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
    await click('保存并编排')
    const paths = p.locator('.react-flow__edge-path')
    await paths.nth(4).waitFor({ state: 'attached' })
    const before = await detail()
    const strokes = () =>
      paths.evaluateAll((lines) =>
        Object.fromEntries(
          lines.map((line) => [
            line.closest('.react-flow__edge').dataset.id,
            getComputedStyle(line).stroke,
          ]),
        ),
      )
    const normal = await strokes()
    // A later ResizeObserver callback can restore missing paths before a
    // Playwright assertion runs. Also check the intervening DOM updates.
    const minimum = await p.locator('.board').evaluateHandle((board) => {
      const count = () => board.querySelectorAll('.react-flow__edge-path').length
      let least = count()
      const observer = new MutationObserver(() => {
        least = Math.min(least, count())
      })
      observer.observe(board, { subtree: true, childList: true })
      return () => {
        observer.disconnect()
        return least
      }
    })
    const checkRoute = async (ids) => {
      const current = await strokes()
      assert.deepEqual(Object.keys(current).sort(), Object.keys(normal).sort())
      assert.deepEqual(
        Object.keys(current)
          .filter((id) => current[id] !== normal[id])
          .sort(),
        ids,
      )
    }
    await click('活动预演')
    await history('reward')
    await rehearse()
    await card('excluded').and(p.locator('.inTrail')).waitFor()
    const rejected = ['condition.no', 'paid.next', 'user.next']
    await checkRoute(rejected)
    const boundary = scene('恰好满额')
    await boundary.getByRole('button', { name: '详情' }).click()
    await boundary.getByRole('button', { name: /发放优惠券/ }).click()
    await card('issued').and(p.locator('.inTrail')).waitFor()
    await checkRoute(['condition.yes', 'coupon.next', 'paid.next', 'user.next'])
    await rehearse('全部重新预演')
    await card('excluded').and(p.locator('.inTrail')).waitFor()
    await checkRoute(rejected)
    await click('关闭活动预演')
    await p.locator('.inTrail').first().waitFor({ state: 'detached' })
    await checkRoute([])
    assert.equal(await minimum.evaluate((read) => read()), 5)
    assert.deepEqual((await detail()).document, before.document)
  })
})

test('导入同编号但端口不同的节点，应用和撤销后均连接当前出口', async (t) => {
  await editorTest(t, async ({ p, click }) => {
    await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
    await click('保存并编排')
    const edge = (port) =>
      p.locator(`.react-flow__edge[data-id="condition.${port}"] .react-flow__edge-path`)
    await edge('yes').waitFor({ state: 'attached' })
    const doc = contracts.template('reward')
    // A replacement document can reuse the condition ID for a single-output node.
    doc.definition.nodes = [
      contracts.createNode('paid'),
      contracts.createNode('user', 'condition'),
      contracts.createNode('end', 'issued'),
    ]
    doc.definition.edges = [
      { source: 'paid', sourcePort: 'next', target: 'condition' },
      { source: 'condition', sourcePort: 'next', target: 'issued' },
    ]
    doc.layout = Object.fromEntries(doc.definition.nodes.map(({ id }) => [id, doc.layout[id]]))
    await p.getByLabel('选择流程文件').setInputFiles({
      name: 'replacement.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc)),
    })
    await click('应用到画布')
    await edge('next').waitFor({ state: 'attached' })
    assert.equal(await p.locator('.react-flow__edge-path').count(), 2)
    await click('撤销')
    await edge('yes').waitFor({ state: 'attached' })
    await edge('no').waitFor({ state: 'attached' })
    assert.equal(await p.locator('.react-flow__edge-path').count(), 5)
  })
})

test('T03–T05 从两笔偏差定位画布并重跑，刷新后只读回放不产生写请求', async (t) => {
  await editorTest(t, async (editor) => {
    const { p, click, card, ctx, base, detail, lab, scene, rehearse, history } = editor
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
    await click('活动预演')
    await history('reward')
    await click('编辑 恰好满额')
    const dialog = p.getByRole('dialog', { name: '编辑场景' })
    const amount = dialog.getByLabel('实付（元）')
    assert.equal(await amount.inputValue(), '100')
    await amount.fill('100.001')
    await click('保存场景')
    await dialog.getByRole('alert').filter({ hasText: '两位小数' }).waitFor()
    await dialog.getByRole('button', { name: '取消' }).click()
    const first = await rehearse()
    assert.equal(first.summary.passed, 4)
    assert.equal(first.summary.failed, 2)
    assert.match(await scene('恰好满额').innerText(), /漏发/)
    assert.match(await scene('次日复购').innerText(), /多发/)
    const restart = await lab.getByRole('button', { name: '全部重新预演' }).boundingBox()
    assert.ok(restart && restart.y + restart.height <= p.viewportSize().height)
    await click('展开预演')
    await click('定位金额判断')
    await lab.getByRole('button', { name: '展开预演' }).waitFor()
    assert.equal(await p.getByLabel('比较方式').last().inputValue(), 'gt')
    await p.getByLabel('比较方式').last().selectOption('gte')
    await lab.getByText('画布已修改，等待复测').waitFor()
    await click('定位限领规则')
    assert.equal(await p.getByLabel('限领规则').inputValue(), 'day')
    await p.getByLabel('限领规则').selectOption('campaign')
    const fixed = await rehearse('全部重新预演')
    assert.equal(fixed.summary.passed, 6)
    await lab.getByText('2 个已修复').waitFor()
    assert.equal(fixed.setVersionId, first.setVersionId)
    assert.deepEqual(fixed.sceneIds, first.sceneIds)
    assert.equal(
      fixed.results.find((r) => r.sceneId === 'last-coupon').state.inventory[0].remaining,
      0,
    )
    await click('保存')
    await p.getByText('修订 3 · 已保存').waitFor()
    const workflow = await detail()
    wrong.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gte'
    wrong.nodes.find((n) => n.type === 'coupon').config.limit = 'campaign'
    assert.deepEqual(workflow.document.definition, wrong)
    const url = base + '/rehearsals/runs?workflowId=' + workflow.id
    const reports = await (await ctx.request.get(url)).json()
    assert.deepEqual(
      reports.items.map((r) => r.id),
      [fixed.id, first.id],
    )
    await p.reload()
    const writes = []
    p.on('request', (r) => {
      if (r.method() !== 'GET' && /\/(rehearsals|simulations)\b/.test(r.url()))
        writes.push(r.url())
    })
    await click('活动预演')
    await click('预演记录')
    await lab.getByRole('button', { name: '回放', exact: true }).last().click()
    await lab.getByText('只读回放').waitFor()
    await lab
      .locator('.rhMetrics')
      .getByText(/失败\s*2/)
      .waitFor()
    const boundary = scene('恰好满额')
    await boundary.getByRole('button', { name: '详情', exact: true }).click()
    await boundary.getByRole('button', { name: /条件判断/ }).click()
    assert.equal(await p.getByLabel('比较方式').last().inputValue(), 'gte')
    assert.match(await boundary.locator('pre:visible').innerText(), /"gt"/)
    await p.setViewportSize({ width: 1280, height: 800 })
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert(await lab.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.deepEqual(writes, [])
    assert.deepEqual(await (await ctx.request.get(url)).json(), reports)
  })
})
test('工作台和画布提供相同的五个模板，组合权益预演核对顺序和库存不足', async (t) => {
  await editorTest(t, async ({ p, click, detail, lab, scene, rehearse, history }) => {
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
    await click('活动预演')
    await history('bundle')
    await lab.getByText('选中 2 个场景，共 2 笔事件').waitFor()
    const first = await rehearse()
    assert.equal(first.summary.passed, 2)
    assert.match(
      await scene('组合权益依次发放').locator('.rhActual').innerText(),
      /20 元券 · 100 积分 · 1 条短信/,
    )
    assert.match(
      await scene('券库存不足').locator('.rhActual').innerText(),
      /未发券，跳过积分和通知/,
    )
    const [granted, denied] = first.results
    assert.deepEqual(
      granted.state.actions.map((a) => a.kind),
      ['coupon', 'points', 'sms'],
    )
    assert.equal(granted.state.inventory[0].remaining, 9)
    assert.deepEqual(
      denied.state.actions.map((a) => a.outcome),
      ['库存不足'],
    )
    const rerun = await rehearse('全部重新预演')
    assert.notEqual(rerun.id, first.id)
    assert.equal(rerun.priorFullId, first.id)
    assert.deepEqual(
      rerun.results.map(({ baseline, comparison, ...result }) => {
        assert.equal(baseline.id, first.id)
        assert.equal(comparison, 'same')
        return result
      }),
      first.results,
    )
    assert.equal((await detail()).revision, 1)
  })
})
test('W05、W07 工作台打开分层和召回模板，查看两次用户查询', async (t) => {
  await editorTest(t, async ({ p, click, lab, scene, rehearse, history }) => {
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
      await click('活动预演')
      await history(label === '会员分层营销' ? 'levels' : 'recall')
      const run = await rehearse()
      assert.equal(run.summary.passed, count)
      if (label === '会员分层营销') {
        assert.match(
          await scene('非会员不发券').locator('.rhActual').innerText(),
          /非会员不发券/,
        )
        for (const [index, amount] of [10, 50, 50, 100].entries()) {
          const row = scene('LV' + (index + 2) + ' 会员')
          assert.match(await row.locator('.rhActual').innerText(), new RegExp(amount + ' 元券'))
        }
      } else {
        const returned = scene('提醒后回访')
        await returned.getByRole('button', { name: '详情', exact: true }).click()
        assert.equal(await returned.getByRole('button', { name: /查询用户信息/ }).count(), 2)
        await click('更多分析')
        await click('用户明细')
        assert.match(
          await returned.innerText(),
          /1 条短信.*12\/18 10:00:00\s+登录.*12\/23 10:00:00\s+召回成功/s,
        )
        assert.match(
          await scene('提醒后未回访').innerText(),
          /1 条短信.*12\/23 10:00:00\s+未召回/s,
        )
        assert.match(await scene('恰好 30 天未登录').innerText(), /0 条短信/)
      }
      await click('返回工作台')
    }
  })
})

test('W03 刷新后从历史续跑，已完成的调试拒绝再次推进且不重复触达', async (t) => {
  await editorTest(t, async ({ p, click, ctx, base, lab, debug }) => {
    await p.locator('.examples button').filter({ hasText: '新用户注册转化' }).click()
    await click('保存并编排')
    await click('活动预演')
    const initial = await debug('始终未支付')
    await click('下一时刻')
    await lab.getByText(/节点轨迹（3 步）/).waitFor()
    const url = base + '/rehearsals/runs/' + initial.id
    const get = async () => (await ctx.request.get(url)).json()
    const started = await get()
    assert.equal(started.done, false)
    const pending = started.results[0].state
    assert.deepEqual(
      pending.steps.map((s) => s.type),
      ['register', 'coupon', 'delay'],
    )
    assert.equal(pending.jobs[0].readyAt - pending.now, 72 * 3600000)
    await p.reload()
    await click('活动预演')
    await click('继续预演')
    await lab.getByText(/节点轨迹（3 步）/).waitFor()
    await lab.getByText(/^等待至 .*12\/19 10:00:00/).waitFor()
    await lab
      .locator('.rhTrail')
      .getByText(/延时等待 · 等待至 .*12\/19 10:00:00/)
      .waitFor()
    assert.deepEqual(await get(), started)
    const time = lab.getByLabel('目标时间（北京时间）')
    await time.fill('2026-12-15T12:00:00')
    assert(await lab.getByRole('button', { name: '推进至', exact: true }).isDisabled())
    await lab.getByText('虚拟时钟不能倒退').waitFor()
    await click('运行至结束')
    await lab.getByText('1 / 1 个场景符合预期').waitFor()
    const done = await get()
    assert.equal(done.done, true)
    const completed = done.results[0].state
    assert.deepEqual(completed.steps.slice(0, 3), pending.steps)
    assert.deepEqual(
      completed.actions.map((a) => a.kind),
      ['coupon', 'sms'],
    )
    assert.equal(completed.actions[1].at, pending.jobs[0].readyAt)
    assert.equal(await time.count(), 0)
    const later = await ctx.request.post(url + '/advance', {
      headers: { 'X-FlowPilot': 'web' },
      data: {
        version: done.version,
        command: { mode: 'until', at: '2026-12-20T10:00:00+08:00' },
      },
    })
    assert.equal(later.status(), 409)
    assert.deepEqual(await get(), done)
    await click('预演记录')
    await lab.getByLabel('预演范围').selectOption('debug')
    await lab.getByLabel('预演进度').selectOption('true')
    await click('回放')
    await lab.getByText('只读回放').waitFor()
    assert.equal(await time.count(), 0)
  })
})
