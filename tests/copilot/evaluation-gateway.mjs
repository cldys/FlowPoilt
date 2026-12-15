import { database } from './fixture.mjs'
export function evaluationGateway() {
  const local = process.argv.includes('--local-model')
  const deep = process.argv.includes('--deepseek')
  if (local === deep) throw Error('请明确选择 --local-model 或 --deepseek')
  const gateway = deep ? database.deepSeekGateway() : database.localGateway()
  if (!gateway) throw Error('请先配置已获授权的模型')
  return gateway
}
