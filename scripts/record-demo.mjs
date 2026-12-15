import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

// A clean guest profile, the loopback demo only. Captions are separate from app content.
const origin = 'http://127.0.0.1:58179'
const dir = mkdtempSync(join(tmpdir(), 'flowpilot-recording-'))
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
})
const size = { width: 1440, height: 960 }
const context = await browser.newContext({
  viewport: size,
  recordVideo: { dir, size },
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
})
await context.route('**/*', (r) =>
  new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
)
const p = await context.newPage()
const start = performance.now()
p.setDefaultTimeout(5500)
const button = (name) => p.getByRole('button', { name, exact: true })
const row = (id) => p.locator('.scRow').filter({ hasText: id })
const css = (sel) => p.locator(sel).first()
const show = async (target, align = 'center') => {
  await target.evaluate((el, block) => {
    document.querySelector('[data-demo-focus]')?.removeAttribute('data-demo-focus')
    el.setAttribute('data-demo-focus', '')
    el.scrollIntoView({ behavior: 'smooth', block })
  }, align)
  await p.waitForTimeout(850)
}
const click = async (name) => {
  const target = typeof name === 'string' ? button(name) : name
  await show(target)
  await target.click()
}
const beat = async (sec, chapter, caption) => {
  const left = sec * 1000 - (performance.now() - start)
  assert(left > -3000, 'Recording fell behind at ' + sec)
  if (left > 0) await p.waitForTimeout(left)
  await p.evaluate(
    ([a, b]) => {
      document.querySelector('#guide strong').textContent = a
      document.querySelector('#guide span').textContent = b
    },
    [chapter, caption],
  )
}
const score = (value) => css('.scStats').getByText(value, { exact: true }).waitFor()
const failures = () => p.locator('.scRow[data-error=true]').count()
try {
  await p.goto(origin)
  await button('体验 AI 纠错').waitFor()
  assert.equal(await p.locator('.scTile').count(), 6)
  await p.addStyleTag({
    content: `
    body { padding-bottom: 120px }
    [data-demo-focus]{outline:3px solid #7260ff !important;outline-offset:3px}
    #guide {position:fixed;bottom:0;left:0;right:0;z-index:9999;display:flex;align-items:center;
      gap:28px;padding:0 68px;background:#14172c;color:white;height:86px;pointer-events:none;
      font: 500 23px/1.4 "PingFang SC",sans-serif}
    #guide strong{color:#b2b1ff;letter-spacing:1px;font-size:19px;border-right:1px solid #52536c;padding-right:28px}
    #guide::after{content:'FLOWPILOT   /   S05';margin-left:auto;color:#b0b6cf;font:600 14px monospace}
    #guide::before{content:"";position:absolute;top:0;left:0;height:4px;background:#83dbbb;animation:elapsed 180s linear forwards}
    @keyframes elapsed{from{width:0}to{width:100%}}`,
  })
  await p.evaluate(() => {
    const guide = document.createElement('div')
    guide.id = 'guide'
    guide.append(document.createElement('strong'), document.createElement('span'))
    document.body.appendChild(guide)
  })
  await beat(1, '01   场景中心', '同样发出两张券，为什么会有两笔订单出错？')
  await show(button('体验 AI 纠错'))
  await beat(7, '01   场景中心', '从 S05 开始。访客只操作自己的副本，所有订单都是合成样本。')
  await click('体验 AI 纠错')
  await button('运行五笔订单').waitFor()
  await beat(14, '02   核对规则', '会员实付满 100 元可领 20 元券，每人整个活动只能领一次。')
  await show(css('.scRules'))
  await beat(23, '02   核对规则', '五笔订单共用一轮库存和领取记录。留意刚好 100 元和跨天复购。')
  await show(css('.scTable'))
  await beat(31, '03   首轮仿真', '先按当前规则运行，逐笔对照独立的预期结果。')
  await click('运行五笔订单')
  await score('3 / 5')
  assert.equal(await failures(), 2)
  await show(css('.scTable'))
  await beat(39, '03   首轮仿真', '只有三笔符合预期。O03 少发一张，O05 却多领了一张。')
  await beat(47, '04   定位偏差', '点击 O03，查看当时的输入和条件分支。')
  await click(row('O03'))
  await show(css('.scInspect'))
  assert.match(await css('.scFocus').innerText(), /> ¥100/)
  await beat(54, '04   定位偏差', '实付恰好 100 元，条件写成了「大于」，这笔订单走了否分支。')
  await show(css('.scFocus'))
  await beat(63, '04   定位偏差', '再看 O05。同一位会员在 O04 已经领过一次。')
  await click(row('O05'))
  await show(css('.scInspect'))
  assert.match(await css('.scFocus').innerText(), /每日一次/)
  await beat(71, '04   定位偏差', '发券节点按天限领，到了次日，系统又发了一张。')
  await show(css('.scFocus'))
  await beat(80, '05   确认修改', '这里展示预置修复建议，未调用真实模型。两处修改都需要确认。')
  await show(css('.scAdvice'))
  await beat(89, '05   确认修改', '可以拒绝建议，自己调整条件。拒绝后副本仍保留原配置。')
  await click('拒绝建议')
  await button('重新查看预置建议').waitFor()
  await show(css('.scRules'))
  await beat(97, '05   确认修改', '重新核对差异。金额包含等号，限领周期改为整个活动。')
  await click('重新查看预置建议')
  await show(css('.scAdvice'))
  await beat(106, '05   确认修改', '确认只会修改副本。上一轮的结果仍然是三笔符合预期。')
  await click('确认应用建议')
  await p.getByText(/副本已修改/).waitFor()
  await score('3 / 5')
  await show(css('.scFix'))
  await beat(115, '06   同样本复测', '用相同的五笔订单重新运行，预期结果保持不变。')
  await click('重新运行五笔订单')
  await score('5 / 5')
  assert.equal(await failures(), 0)
  await show(css('.scTable'))
  await beat(123, '06   同样本复测', '五笔全部符合预期。现在两张券分别发给了 O03 和 O04。')
  await beat(131, '06   同样本复测', '再次打开 O05，核对发券节点的限领周期与拦截原因。')
  await click(row('O05'))
  await show(css('.scInspect'))
  assert.match(await css('.scFocus').innerText(), /活动限一次/)
  await beat(141, '07   只读回放', '打开第一轮历史报告，比较修复前的执行路径。')
  await click('只读回放')
  await p.getByText('第 1 轮 · 只读回放').waitFor()
  await css('.scPlayer').waitFor()
  assert.equal(await failures(), 2)
  const writes = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(r.method())
  })
  await beat(149, '07   只读回放', '时间线读取原始快照。播放期间没有重新执行，也没有再次发券。')
  await click('播放时间线')
  await show(css('.scInspect'))
  await beat(
    160,
    '07   只读回放',
    '逐步查看每个节点的输入、输出和路径，首轮的两处偏差仍然可查。',
  )
  await beat(169, '08   回到副本', '返回修复后的副本，核对最终结果。')
  await click('返回当前副本')
  await score('5 / 5')
  await show(css('.scStats'))
  assert.deepEqual(writes, [])
  await beat(174, '08   回到副本', '从 3 / 5 到 5 / 5。逐单验证才能发现总数掩盖的错误。')
  await p.waitForTimeout(6000)
} finally {
  await context.close()
  await browser.close()
}
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-i',
  await p.video().path(),
  '-vf',
  'trim=start=1.5,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=4,fps=24,format=yuv420p',
  '-t',
  '180',
  '-c:v',
  'libx264',
  '-crf',
  '19',
  '-movflags',
  '+faststart',
  join(dir, 'flowpilot-demo.mp4'),
])
console.log('S05 · 3/5 → 5/5 · 回放无写入', join(dir, 'flowpilot-demo.mp4'))
