// Opt-in only. This file is excluded from all automatic suites.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database } from './fixture.mjs'
import { evaluate } from './nodes.mjs'
test('A07 · 已授权的本地真实模型连续三轮评测', async (t) => {
  const gateway = database.localGateway()
  assert.ok(gateway && process.argv.includes('--local-model'), '请显式指定已获授权的本地模型')
  const f = await lab(t)
  const rows = await evaluate(f, gateway)
  console.log(
    JSON.stringify({
      model: gateway.model,
      rounds: rows,
      hits: rows.filter((r) => r.pass).length,
    }),
  )
  assert.ok(
    rows.every((r) => r.pass),
    '每轮均需首次返回合法高频分类和合规短信',
  )
})
