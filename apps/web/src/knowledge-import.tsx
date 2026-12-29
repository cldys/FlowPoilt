import { useState } from 'react'
import { FileUp, Upload } from 'lucide-react'
import type { KnowledgePreview } from '@flowpilot/contracts'
import { api, ApiError } from './api'

function Changes({ preview }: { preview: KnowledgePreview }) {
  const groups = [
    { label: '新增', names: preview.added },
    { label: '替换', names: preview.replaced },
    { label: '跳过', names: preview.skipped },
  ]
  if (preview.rejected.length) groups.unshift({ label: '未导入', names: preview.rejected })
  return (
    <details className="importChanges">
      <summary>
        {groups.map(({ label, names }) => (
          <span key={label} data-error={names === preview.rejected}>
            {label} {names.length}
          </span>
        ))}
      </summary>
      <ul>
        {groups.flatMap(({ label, names }) =>
          names.map((name, index) => (
            <li key={label + index} data-error={names === preview.rejected}>
              <b>{label}</b>
              {name}
            </li>
          )),
        )}
      </ul>
    </details>
  )
}

type Props = {
  cloudEnabled: boolean
  submitted: (id: string) => void
  refresh: () => void
}

export function KnowledgeImport({ cloudEnabled, submitted, refresh }: Props) {
  const [files, setFiles] = useState<File[]>([])
  const [preview, setPreview] = useState<KnowledgePreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  function reset() {
    setFiles([])
    setPreview(undefined)
    setError('')
    setNotice('')
  }
  async function upload(selection: File[], plan?: KnowledgePreview) {
    if (busy || !cloudEnabled || !selection.length) return
    if (selection.length > 200) {
      reset()
      setError('每批最多导入 200 篇，请分批选择文档。')
      return
    }
    setBusy(true)
    setFiles(selection)
    setPreview(plan)
    setError('')
    setNotice('')
    const data = new FormData()
    for (const file of selection) data.append('files', file)
    try {
      if (!plan) {
        setPreview(await api('/knowledge/imports/preview', data))
        return
      }
      data.append('token', plan.token)
      const { batchId } = await api('/knowledge/imports', data)
      reset()
      const skipped = plan.rejected.length ? '未导入 ' + plan.rejected.length + ' 篇。' : ''
      setNotice(
        (batchId
          ? '已提交 ' +
            (plan.added.length + plan.replaced.length) +
            ' 篇，离开页面后仍会继续处理。'
          : '没有需要更新的文档。') + skipped,
      )
      if (batchId) submitted(batchId)
    } catch (e) {
      const failure = e instanceof ApiError ? e : undefined
      if (failure?.status === 409) {
        setPreview(undefined)
        setError(failure.detail || '预览已失效，请重新预览。')
        refresh()
      } else {
        if (failure?.status === 403) refresh()
        setError(
          failure?.detail || (plan ? '导入失败，请重试。' : '预览失败，请检查文件后重试。'),
        )
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <aside className="knowledgeUpload" aria-label="导入文档">
      <div className="toolbar">
        <h2 className="sectionTitle">
          <Upload size={18} />
          导入文档
        </h2>
      </div>
      <div className="list">
        <label className="knowledgeFile">
          <FileUp size={26} />
          选择文档
          <input
            type="file"
            aria-label="选择文档"
            multiple
            accept=".md,.zip"
            disabled={busy || !cloudEnabled}
            onChange={(e) => {
              const selection = Array.from(e.target.files ?? [])
              e.target.value = ''
              void upload(selection)
            }}
          />
          <small>一个或多个 .md 文件，或一个 ZIP 压缩包</small>
        </label>
        {!cloudEnabled ? (
          <p role="alert">未启用百炼检索，暂时无法导入文档。</p>
        ) : (
          <>
            <small>
              每批最多 200 篇。ZIP 解压后最多 20 MB，只导入各级目录中的 .md
              文件。文档只显示文件名，不同目录的同名文件分别导入。
            </small>
            <div className="importScope">
              <b>工作区公开 · 百炼向量检索与重排</b>
              <small>
                文档片段将发给百炼。启用 DeepSeek 时，获准的云端片段也会发给 DeepSeek
                用于回答。仅上传允许外发的内容。
              </small>
            </div>
            {error && <p role="alert">{error}</p>}
            {!!files.length && (
              <div className="importSelection">
                <b>
                  {files.length === 1 ? files[0]!.name : '已选择 ' + files.length + ' 个文件'}
                </b>
                {preview && (
                  <>
                    <Changes key={preview.token} preview={preview} />
                    {!!preview.duplicates?.length && (
                      <details className="importChanges importDuplicates">
                        <summary>
                          有 {preview.duplicates.length} 篇与其他路径的文档正文相同
                        </summary>
                        仍按各自路径导入，不会自动合并或删除。
                        <ul>
                          {preview.duplicates.map((name, index) => (
                            <li key={index}>{name}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {preview.replaced.length > 0 && (
                      <small>
                        已可检索的原版会保留到新版生效。确认后会移除本次替换的同名失败任务。
                      </small>
                    )}
                  </>
                )}
                <div className="actions">
                  <button className="secondary" onClick={reset} disabled={busy}>
                    取消
                  </button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void upload(files, preview)}
                  >
                    {preview
                      ? busy
                        ? '正在导入…'
                        : '确认导入'
                      : busy
                        ? '正在预览…'
                        : '重新预览'}
                  </button>
                </div>
              </div>
            )}
            {notice && <p role="status">{notice}</p>}
          </>
        )}
      </div>
    </aside>
  )
}
