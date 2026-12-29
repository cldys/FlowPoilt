// Run from the project root after building, with the local integration test environment.
// withHttp creates a disposable database and synthetic credentials, keeping real drafts off camera.
import test from 'node:test'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceDemo } from '../tests/helpers/workspace-demo.mjs'
import { withHttp } from '../tests/http-fixture.mjs'

async function record({ base, cfg, request }) {
  const origin = new URL(base).origin
  const dir = mkdtempSync(join(tmpdir(), 'flowpilot-recording-'))
  const size = { width: 1440, height: 1010 }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const worker = spawn(process.execPath, ['apps/worker/dist/main.js'], {
    env: { ...process.env, ...cfg },
    stdio: 'ignore',
  })
  let page, trim
  try {
    for (let i = 0; !(await (await request('/health')).json()).ready; i++) {
      if (i === 60) throw Error('隔离服务未就绪')
      await pause(200)
    }
    const context = await browser.newContext({
      viewport: size,
      recordVideo: { dir, size },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    })
    await context.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    )
    page = await context.newPage()
    page.setDefaultTimeout(10000)
    const start = performance.now()
    await workspaceDemo(page, origin, cfg.DEMO_PASSWORD, async (target, title, caption) => {
      if (trim === undefined) {
        await page.addStyleTag({
          content: `
            .editor {position: relative; height: calc(100dvh - 86px) !important}
            [data-demo-focus] {outline: 3px solid #7764ff !important; outline-offset: 2px}
            #guide {position: fixed; inset: auto 0 0; z-index: 9999; display: flex; align-items: center;
              gap: 28px; padding: 0 60px; background: #14172c; color: white; height: 86px;
              pointer-events: none; font: 500 22px/1.4 "PingFang SC", sans-serif}
            #guide strong {color: #b2b1ff; font-size: 20px; border-right: 1px solid #52536c; padding-right: 28px}
            #guide::after {content: 'FLOWPILOT'; margin-left: auto; color: #b0b6cf; font: 600 16px monospace}
          `,
        })
        trim = (performance.now() - start) / 1000 + 0.5
      }
      await target.evaluate(
        (el, [title, caption]) => {
          const parent = el.closest('dialog') ?? document.body
          const guide = document.querySelector('#guide') ?? document.createElement('div')
          guide.id = 'guide'
          const strong = document.createElement('strong')
          strong.textContent = title
          guide.replaceChildren(strong, caption)
          parent.appendChild(guide)
          document.querySelector('[data-demo-focus]')?.removeAttribute('data-demo-focus')
          el.setAttribute('data-demo-focus', '')
          el.scrollIntoView({ block: 'nearest' })
        },
        [title, caption],
      )
      await pause(4850)
    })
    await context.close()
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) {
      const stopped = once(worker, 'exit')
      worker.kill('SIGTERM')
      await stopped
    }
    await browser.close()
  }
  const file = join(dir, 'flowpilot-demo.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-ss',
    String(trim),
    '-i',
    await page.video().path(),
    '-vf',
    'fps=24,format=yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-movflags',
    '+faststart',
    file,
  ])
  console.log(
    '会员满额礼 · 复用 2 个历史场景并编辑预期 · 从 2 个失败到全部通过 · 只读回放',
    file,
  )
}

process.env.FLOWPILOT_AI_PROVIDER = 'off'
process.env.FLOWPILOT_RETRIEVAL_PROVIDER = 'off'
test('录制工作台纠错演示', (t) => withHttp(t, record, resolve('apps/web/dist')))
