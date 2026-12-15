import assert from 'node:assert/strict'
import test from 'node:test'
import { checkMessage } from '../scripts/check-commits.mjs'
const id = 'prepare-portfolio-delivery'
const known = [id, 'add-scenario-center']
const verify = (msg) => checkMessage(msg, known, [id])
const trailer = '\n\nRefs: ' + id
const title = 'feat(scenario): 限制访客会话创建'
test('提交标题按 Unicode 码点计数，拒绝英文摘要、范围、标点和超长标题', () => {
  const edge = title + '🟢'.repeat(72 - [...title].length)
  verify(edge + trailer)
  for (const bad of [
    edge + '字',
    'Fix: 修正',
    'fix(A): 修正',
    'feat(a--b): 修正',
    'fix: change',
    'update: 修改',
    'feat:  修改',
    title + '。',
    title + '.',
    title + ' ',
  ])
    assert.throws(() => verify(bad + trailer), /标题/)
})
test('Refs 校验存在性、实际变更、尾注位置和重复引用', () => {
  verify(title + trailer)
  verify(
    'feat(db)!: 修改演示数据单位\n\n迁移与回退说明。\n\nBREAKING CHANGE: 单位变化\nRefs: ' + id,
  )
  checkMessage('ci: 校验提交消息', known)
  for (const bad of [
    '',
    '\n\nRefs: unknown',
    '\n\nRefs: add-scenario-center',
    trailer + '\nRefs: ' + id,
    trailer + '\n\n额外正文',
    trailer.replace('Refs', 'refs'),
    trailer + ' ',
    '\n\n正文\nRefs: ' + id,
  ])
    assert.throws(() => verify(title + bad), /Refs/)
})
