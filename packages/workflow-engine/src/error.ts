import type { Problem } from '@flowpilot/contracts'
export class EngineError extends Error {
  constructor(readonly problems: Problem[]) {
    super(
      problems
        .map((p) => [p.nodeId, p.field, p.message].filter(Boolean).join(' · '))
        .join('；'),
    )
  }
}
