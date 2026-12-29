import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url))
const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = require('@zip.js/zip.js')
const file = (originalname, body) => ({ originalname, buffer: Buffer.from(body) })
const { readKnowledgeFiles } = require('./dist/knowledge-files')
async function read(files) {
  const { sources } = await readKnowledgeFiles(files)
  return Promise.all(
    sources.map(async (file) => ({ title: file.title, body: await file.read() })),
  )
}

async function zip(entries) {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  for (const [name, content, options] of entries) {
    await writer.add(name, new Uint8ArrayReader(Buffer.from(content)), options)
  }
  return file('活动.zip', await writer.close())
}

function rejected(files, message) {
  return assert.rejects(read(files), (e) => e.getStatus() === 400 && message.test(e.message))
}

test('保留中文名称、完整正文与空格，普通 Markdown 不受单篇旧限额或 ZIP 配额影响', async () => {
  const body = 'a'.repeat(20 * 1024 * 1024 + 1)
  assert.deepEqual(await read([file('规则.md', body), file('礼品.MD', '\uFEFF  奖励\n')]), [
    { title: '规则.md', body },
    { title: '礼品.MD', body: '  奖励\n' },
  ])
})

test('ZIP 只取 Markdown 文件名，忽略图片和嵌套压缩包，错误提示也不带目录', async () => {
  const archive = await zip([
    ['README.md', '总览'],
    ['规则/会员/README.MD', '会员政策'],
    ['图标.png', [255, 0]],
    ['附件.zip', [255, 0]],
  ])
  assert.deepEqual(await read([archive]), [
    { title: 'README.md', body: '总览' },
    { title: 'README.MD', body: '会员政策' },
  ])
  await rejected([await zip([['目录/空.md', '  ']])], /^空\.md .*空/)
  await rejected([await zip([['目录/无效.md', [0xff]]])], /^无效\.md .*UTF-8/)
})

test('从服务端临时文件读取正文及以 ./ 开头的 ZIP 目录，不使用磁盘名称作标题', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'upload')
  await writeFile(path, '内容')
  assert.deepEqual(await read([{ originalname: '文章.md', path }]), [
    { title: '文章.md', body: '内容' },
  ])
  const archive = await zip([['./目录/说明.md', '简介']])
  await writeFile(path, archive.buffer)
  assert.deepEqual(await read([{ originalname: '包.zip', path }]), [
    { title: '说明.md', body: '简介' },
  ])
})

test('普通文件和 ZIP 共用每批 200 篇规则，不接受混合上传、同名歧义或无效正文', async () => {
  const files = Array.from({ length: 201 }, (_, i) => file(i + '.md', '规则'))
  assert.equal((await read(files.slice(0, 200))).length, 200)
  await rejected(files, /200/)
  await rejected(
    [await zip(files.map(({ originalname }) => [originalname, '规则', { level: 0 }]))],
    /200/,
  )
  await rejected([], /选择/)
  await rejected([file('a.txt', 'abc')], /Markdown/)
  await rejected([files[0], file('x.zip', '')], /ZIP/)
  await rejected([files[0], files[0]], /同名/)
  await rejected([file('空文档.md', '  \n')], /空/)
  await rejected([file('规则.md', [0xff])], /UTF-8/)
  await rejected([file('规则.md', [65, 0, 66])], /UTF-8/)
})

test('按 ZIP 解压总量计入非 Markdown 条目，超出 20 MiB 拒绝整包', async () => {
  const archive = await zip([
    ['图片.png', Buffer.alloc(20 * 1024 * 1024)],
    ['规则.md', 'a'],
  ])
  await rejected([archive], /20 MB/)
})

test('拒绝无 Markdown、越界路径、符号链接与校验损坏的 ZIP', async () => {
  await rejected([await zip([['a.txt', 'text']])], /Markdown/)
  for (const name of ['../a.md', 'a/../b.md', '/a.md', 'C:\\a.md']) {
    await rejected([await zip([[name, 'text']])], /ZIP/)
  }
  await rejected([await zip([['link.md', 'a.md', { unixMode: 0o120777 }]])], /ZIP/)
  await rejected([file('a.zip', 'broken')], /ZIP/)
  const corrupt = await zip([['a.md', 'known text', { level: 0 }]])
  const offset = corrupt.buffer.indexOf('known text')
  assert.ok(offset > 0)
  corrupt.buffer[offset] ^= 1
  await rejected([corrupt], /ZIP/)
})
