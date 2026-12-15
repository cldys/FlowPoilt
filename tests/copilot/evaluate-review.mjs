// Separate opt-in evaluation. No connection is opened by default.
import assert from 'node:assert/strict'
import { database } from './fixture.mjs'
import { scoreReview } from './score.mjs'
const gateway = database.localGateway()
assert.ok(gateway && process.argv.includes('--local-model'), '请显式指定已获授权的本地模型')
const result = await scoreReview(gateway)
console.log(JSON.stringify({ model: gateway.model, ...result }))
if (result.accuracy !== 1) process.exitCode = 1
