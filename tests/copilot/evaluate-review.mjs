// Separate opt-in evaluation. No connection is opened by default.
import { evaluationGateway } from './evaluation-gateway.mjs'
import { scoreReview } from './score.mjs'
const gateway = evaluationGateway()
const result = await scoreReview(gateway)
console.log(JSON.stringify({ model: gateway.model, ...result }))
if (result.accuracy !== 1) process.exitCode = 1
