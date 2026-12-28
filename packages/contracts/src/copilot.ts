import { z } from 'zod'
import { expectation, simulationExample, type SimulationExample } from './simulation'
import { sceneRequest } from './preflight-generation'
import type { RehearsalScene } from './rehearsal'
import { nodeTypes, workflowDocument } from './workflow/schema'
export const aiSession = z.strictObject({ workflowId: z.uuid() })
export const aiInput = z
  .strictObject({
    instruction: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .regex(/^[^\0]+$/),
    revision: z.int().positive(),
    document: workflowDocument,
    source: z.enum(['model', 'preflight', 'audit']),
    rehearsal: sceneRequest.optional(),
  })
  .refine((input) => !input.rehearsal || input.source === 'preflight')
  .refine((input) => input.source !== 'audit' || input.instruction === '检查流程')
export type AiInput = z.infer<typeof aiInput>
export type AiErrorCode =
  | 'stream_limit'
  | 'content_limit'
  | 'output_limit'
  | 'interrupted'
  | 'authentication'
  | 'insufficient_balance'
  | 'rate_limit'
  | 'timeout'
  | 'invalid_response'
  | 'provider_error'
  | 'cancelled'
export type AiDiagnostics = {
  httpStatus?: number
  errorCode?: AiErrorCode
  contentChars: number
  streamChars: number
  finishReason?:
    | 'stop'
    | 'tool_calls'
    | 'length'
    | 'content_filter'
    | 'insufficient_system_resource'
    | 'other'
  done: boolean
}
export type AiCall = {
  id: string
  attempt: number
  model: string
  promptVersion: string
  status: string
  providerId?: string
  inputTokens?: number
  outputTokens?: number
  elapsedMs: number
  diagnostics?: AiDiagnostics | null
}
export type AiEvent =
  | { type: 'tool' | 'text'; text: string }
  | { type: 'discardText' }
  | { type: 'error'; text: string; call?: AiCall }
  | {
      type: 'done'
      messageId: string
      call?: AiCall
      patch?: Proposal
      citations?: Citation[]
      findings?: FlowFinding[]
      sample?: SimulationExample
      scenes?: RehearsalScene[]
      purposes?: Record<string, string>
    }

const plain = (size: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(size)
    .regex(/^[^\0]+$/)
export const preflightResult = z.union([
  z.strictObject({ questions: z.array(plain(300)).min(1).max(10) }),
  z.strictObject({
    sample: simulationExample.safeExtend({
      expected: z
        .array(expectation.omit({ reason: true, path: true, pointEntries: true }))
        .min(2)
        .max(100),
    }),
    purposes: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), plain(300)),
  }),
])
// V2 generates independent scenes. IDs and provenance are assigned by the server.
export const rehearsalCandidates = z.union([
  z.strictObject({ questions: z.array(plain(300)).min(1).max(10) }),
  z.strictObject({
    scenes: z
      .array(
        z.strictObject({
          purpose: plain(160),
          basis: plain(120),
          angles: sceneRequest.shape.angles,
          sample: simulationExample.safeExtend({
            expected: z
              .array(expectation.omit({ path: true }))
              .min(1)
              .max(100),
          }),
        }),
      )
      .min(1)
      .max(20),
  }),
])
export const knowledgeDelete = z.strictObject({
  replacesId: z.uuid().nullable(),
  candidateId: z.uuid().nullable(),
})
export type KnowledgeDelete = z.infer<typeof knowledgeDelete>
export type KnowledgePreview = {
  token: string
  added: string[]
  replaced: string[]
  skipped: string[]
  rejected: string[]
  duplicates?: string[]
}
export const knowledgeQuestion = z.strictObject({ question: plain(500) })
export const knowledgeAsk = knowledgeQuestion
  .extend({
    requestId: z.uuid(),
    sessionId: z.uuid().optional(),
    previousId: z.uuid().optional(),
    documentId: z.uuid().optional(),
  })
  .refine((q) => Boolean(q.sessionId) === Boolean(q.previousId))
export type KnowledgeAsk = z.infer<typeof knowledgeAsk>
export type KnowledgeSession = { id: string; title: string; updatedAt: string }
export type KnowledgeStage = 'search' | 'rank' | 'generate' | 'verify' | 'retry'
export type KnowledgeAnswer = {
  status: 'answered' | 'insufficient' | 'clarify'
  claims: { text: string; refs: number[] }[]
}
export type KnowledgeDiagnostics = {
  vector: number
  lexical: number
  unique: number
  evidence: number
  references: number
  rounds: number
  elapsedMs: number
  calls: {
    kind: string
    model: string
    elapsedMs: number
    tokens: number | null
    status: string
  }[]
}
export type KnowledgeTurn = {
  id: string
  question: string
  documentId: string | null
  citations: Citation[]
  unavailable: boolean
  answer?: KnowledgeAnswer
  local?: Citation[]
  diagnostics?: KnowledgeDiagnostics
}
export type KnowledgeConversation = { id: string; turns: KnowledgeTurn[] }
export const searchKnowledgeArgs = z.strictObject({})
export const searchKnowledgeTool = {
  name: 'search_knowledge',
  description: '用用户的原问题查证其有权读取的业务规则和文档，返回原文出处。无参数。',
  parameters: z.toJSONSchema(searchKnowledgeArgs),
}
export type Citation = {
  id: string
  title: string
  ordinal: number
  passage: string
  quote: string
  rerankScore?: number
}
export type KnowledgeDoc = {
  cloud: boolean
  id: string
  title: string
  visibility: 'public' | 'private'
  status: 'pending' | 'embedding' | 'indexing' | 'ready' | 'failed'
  createdAt: string
  batchId: string | null
  replacesId: string | null
  error: string | null
}
export const classificationOutput = z.strictObject({ category: z.string().min(1).max(30) })
export const copyOutput = z.strictObject({ text: z.string().trim().min(1).max(1000) })
export const flowAuditResult = z.strictObject({
  findings: z
    .array(
      z.strictObject({
        level: z.enum(['risk', 'suggestion']),
        nodeId: plain(64),
        relatedId: plain(64).optional(),
        title: plain(80),
        impact: plain(500),
        advice: plain(500),
      }),
    )
    .max(10),
})
export type FlowFinding = z.infer<typeof flowAuditResult>['findings'][number]
const money = z.int().positive().max(999999999)
export const configUpdate = z.strictObject({
  nodeId: plain(64),
  field: plain(100),
  value: z.union([
    z.int().nonnegative(),
    z.string().min(1).max(1000),
    z.boolean(),
    z.array(plain(30)).min(2).max(10),
  ]),
  reason: plain(500),
})
export type ConfigUpdate = z.infer<typeof configUpdate>
export const configUpdates = z.array(configUpdate).min(1).max(100)
// Keep the model tool compact. The server parses the complete graph with workflowDefinition.
const creation = z.strictObject({
  kind: z.literal('create'),
  definition: z.strictObject({
    schemaVersion: z.literal(1).optional(),
    nodes: z
      .array(
        z.strictObject({
          id: plain(64),
          type: z.enum(nodeTypes),
          config: z.record(z.string(), z.unknown()),
        }),
      )
      .min(1)
      .max(100),
    edges: z
      .array(
        z.strictObject({
          source: plain(64),
          sourcePort: z.enum(['next', 'yes', 'no']),
          target: plain(64),
        }),
      )
      .max(200),
  }),
})
const configuration = z.strictObject({ kind: z.literal('configure'), updates: configUpdates })
export const proposalCommand = z.strictObject({
  edit: z.discriminatedUnion('kind', [
    creation,
    configuration,
    z.strictObject({ kind: z.literal('threshold'), thresholdFen: money }),
    z.strictObject({ kind: z.literal('face'), couponFen: money }),
  ]),
})
export function proposalToolFor(empty: boolean) {
  return {
    name: 'propose',
    description: empty
      ? '为当前空白画布编排完整流程。返回 edit.kind=create 和 edit.definition，包含 nodes 与 edges。'
      : '仅生成修改预览。edit.kind=configure，updates 每项只改一个 config 叶字段，field 不含 config 前缀。金额用分，节点标识用原值。',
    parameters: z.toJSONSchema(z.strictObject({ edit: empty ? creation : configuration })),
  }
}
export const decideProposal = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('reject') }),
  z.strictObject({
    decision: z.literal('apply'),
    document: workflowDocument,
    revision: z.int().positive(),
  }),
])
export type Proposal = {
  revision: number
  before: z.infer<typeof workflowDocument>
  after: z.infer<typeof workflowDocument>
  changes: { nodeId: string; label: string; from: string; to: string; reason?: string }[]
}
export const rewardBrief =
  '订单支付成功后，查询用户是否为会员。会员单笔实付满 100 元，发一张 20 元券。每人整个活动期间只能领一次。不满足就结束。'
