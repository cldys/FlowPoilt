import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeftRight, FileChartColumn, Workflow, X } from 'lucide-react'
import type { approvalDetail } from '@flowpilot/contracts'
import { Difference } from './editor/comparison'
import { ApprovalFlow } from './approval-flow'
import { ApprovalReport } from './approval-report'

export function ApprovalViewer({
  approval,
  user,
  initialView,
  onClose,
}: {
  approval: ReturnType<typeof approvalDetail.parse>
  user: string
  initialView: 'flow' | 'report'
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState<'flow' | 'report' | 'comparison'>(initialView)
  // Mount on first request and keep the chosen scene when cross-checking the diagram.
  const [openedReport, setOpenedReport] = useState(initialView === 'report')
  const { previous, revision } = approval
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog ref={dialog} className="approvalViewer" aria-label="送审材料" onClose={onClose}>
      <header>
        <div className="viewerTitle">
          <strong title={approval.title}>{approval.title}</strong>
          <span>送审版本 V{revision}</span>
        </div>
        <div className="viewerSwitch" role="group" aria-label="送审材料视图">
          <button
            aria-pressed={view === 'report'}
            disabled={!approval.report}
            onClick={() => {
              setOpenedReport(true)
              setView('report')
            }}
          >
            <FileChartColumn size={16} />
            预演报告
          </button>
          <button aria-pressed={view === 'flow'} onClick={() => setView('flow')}>
            <Workflow size={16} />
            活动流程
          </button>
        </div>
        <div className="viewerTools">
          {previous && view !== 'report' && (
            <button onClick={() => setView(view === 'flow' ? 'comparison' : 'flow')}>
              <ArrowLeftRight size={15} />
              {view === 'flow' ? '对比上次送审内容' : '返回流程'}
            </button>
          )}
          <button aria-label="关闭" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>
      </header>
      {openedReport && (
        <div hidden={view !== 'report'} className="viewerReport">
          <ApprovalReport approval={approval} user={user} />
        </div>
      )}
      {view === 'comparison' && previous && (
        <section className="viewerComparison" aria-label="送审版本对比">
          <Difference
            before={previous}
            after={approval}
            labels={['修订 ' + previous.revision, '修订 ' + revision]}
          />
        </section>
      )}
      {view === 'flow' && <ApprovalFlow document={approval.document} />}
    </dialog>
  )
}
