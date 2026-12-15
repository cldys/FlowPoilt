import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import contracts from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'

test('X06 · 一百节点缩放、定位、拖拽、保存、重开与导出对账', async (t) => {
  await withHttp(
    t,
    async (ctx) => {
      const doc = contracts.emptyDocument()
      doc.viewport = { x: 50, y: 50, zoom: 0.75 }
      for (let i = 0; i < 100; i++) {
        const id = 'n' + i
        doc.definition.nodes.push(
          contracts.createNode(i === 0 ? 'manual' : i === 99 ? 'end' : 'user', id),
        )
        doc.layout[id] = { x: (i % 10) * 260, y: Math.floor(i / 10) * 125 }
        if (i)
          doc.definition.edges.push({ source: 'n' + (i - 1), target: id, sourcePort: 'next' })
      }
      assert.deepEqual(contracts.validateGraph(doc.definition), [])
      const { draft, api } = await fixture(ctx)
      const flow = await draft(doc)
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      try {
        const page = await browser.newPage({
          viewport: { width: 1440, height: 960 },
          acceptDownloads: true,
        })
        page.setDefaultTimeout(8500)
        const click = (name) => page.getByRole('button', { name, exact: true }).click()
        await page.goto(new URL('/#/login', ctx.base).href)
        await page.locator('#email').fill('operator-a@flowpilot.test')
        await page.locator('#password').fill(ctx.cfg.DEMO_PASSWORD)
        await click('登录')
        await page.locator('.examples').waitFor()
        const loaded = async () => {
          await page.locator('.react-flow__node').nth(99).waitFor({ state: 'visible' })
          await page.locator('.react-flow__edge').nth(98).waitFor({ state: 'attached' })
        }
        const begin = performance.now()
        await click('编排流程')
        await loaded()
        const openMs = Math.round(performance.now() - begin)
        const scale = () =>
          page.locator('.react-flow__viewport').evaluate((e) => getComputedStyle(e).transform)
        const before = await scale()
        await page.locator('.react-flow__controls-zoomin').click()
        await page.waitForFunction(
          (old) =>
            getComputedStyle(document.querySelector('.react-flow__viewport')).transform !== old,
          before,
        )
        const node = page.locator('.react-flow__node[data-id="n11"]')
        await node.click()
        const pos = await node.boundingBox()
        const x = pos.x + pos.width / 2,
          y = pos.y + pos.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 34, y + 28, { steps: 10 })
        await page.mouse.up()
        const save = performance.now()
        await click('保存')
        await page.getByText('修订 2 · 已保存').waitFor()
        const saveMs = Math.round(performance.now() - save)
        const saved = (await api('/workflows/' + flow.id)).document
        assert.notDeepEqual(saved.layout.n11, doc.layout.n11)
        assert.deepEqual(saved.definition, doc.definition)
        await page.reload()
        await loaded()
        const got = page.waitForEvent('download')
        await click('导出')
        const { readFile } = await import('node:fs/promises')
        const exported = JSON.parse(await readFile(await (await got).path(), 'utf8'))
        assert.deepEqual(exported.definition, doc.definition)
        assert.deepEqual(exported.layout, saved.layout)
        t.diagnostic(JSON.stringify({ openMs, saveMs, engine: browser.version() }))
      } finally {
        await browser.close()
      }
    },
    resolve('apps/web/dist'),
  )
})
