import ELK from 'elkjs/lib/elk-api'
import workerUrl from 'elkjs/lib/elk-worker.min.js?url'
import type { WorkflowDefinition } from '@flowpilot/contracts'

export async function arrange({ nodes, edges }: WorkflowDefinition) {
  const elk = new ELK({ workerUrl })
  let timer: number | undefined
  try {
    const job = elk.layout({
      id: '@root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.spacing.nodeNode': '58',
        'elk.layered.spacing.nodeNodeBetweenLayers': '60',
        'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      },
      children: nodes.map((n) => ({ id: n.id, width: 210, height: 70 })),
      edges: edges.map((e) => ({
        id: e.source + '.' + e.sourcePort,
        sources: [e.source],
        targets: [e.target],
      })),
    })
    const output = await Promise.race([
      job,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('布局超时')), 10000)
      }),
    ])
    if (output.children?.length !== nodes.length) throw Error('布局不完整')
    return Object.fromEntries(output.children.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]))
  } finally {
    clearTimeout(timer)
    elk.terminateWorker()
  }
}
