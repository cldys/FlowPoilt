import { memo, useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import type { Element, Root, RootContent } from 'hast'
import remarkGfm from 'remark-gfm'
import remend, { isWithinCodeBlock } from 'remend'
import type { Turn } from './copilot'
import './copilot-answer.css'

function CopyButton({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('已复制')
    } catch {
      setFeedback('复制失败，请手动复制')
    }
  }

  const Icon = feedback === '已复制' ? Check : Copy
  return (
    <button className="aiCopy" type="button" title={label} aria-label={label} onClick={copy}>
      <Icon size={14} aria-hidden />
      <span role="status">{feedback || label}</span>
    </button>
  )
}

const components: Components = {
  // Model output must never load a remote resource on the reader's behalf.
  img: ({ alt }) => <>{alt}</>,
  a: ({ href, children }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  table: ({ children }) => (
    <div className="aiTable">
      <table>{children}</table>
    </div>
  ),
  pre: ({ node, children }) => {
    const code = node?.children[0]
    const value = code?.type === 'element' && code.children[0]
    const text = value && value.type === 'text' ? value.value.replace(/\n$/, '') : ''
    const classes = code?.type === 'element' && code.properties.className
    const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, '') : ''
    return (
      <div className="aiCode">
        <div>
          <span>{language}</span>
          <CopyButton label="复制代码" text={text} />
        </div>
        <pre>{children}</pre>
      </div>
    )
  },
}

function markdownText(text: string, state: Turn['state']) {
  const streaming = state === 'active'
  const partial = streaming || state === 'error'
  // Keep list comparisons (e.g. "- > 100 元") literal even after the last frame.
  const value = remend(text, {
    comparisonOperators: true,
    singleTilde: false,
    katex: false,
    bold: partial,
    boldItalic: partial,
    italic: partial,
    inlineCode: partial,
    strikethrough: partial,
    pendingInlineMarkers: streaming,
    htmlTags: streaming,
    links: streaming,
    images: streaming,
    linkMode: 'text-only',
    setextHeadings: streaming,
  })
  if (!streaming) return value
  // An incomplete closing fence would otherwise appear as a line of copyable code.
  const fence = /\n {0,3}(?:`{1,2}|~{1,2})$/.exec(value)
  if (fence && isWithinCodeBlock(value, fence.index)) return value.slice(0, fence.index)
  // GFM cannot recognize a table until the separator covers every column.
  const header = /(?:^|\n\n)(\|[^\n]+\|)\n(\|[ \t:|-]*)?$/.exec(value)
  if (!header?.[1] || isWithinCodeBlock(value, value.length)) return value
  const columns = header[1].split(/(?<!\\)\|/).length - 2
  const separator = header[2] ?? ''
  if (columns < 2 || separator.split(/-+/).length > columns) return value
  return value.slice(0, value.length - separator.length) + '| --- '.repeat(columns) + '|'
}

// Keep the cursor beside the last words, including in nested lists. Never put it in copied code.
function streamingCursor() {
  return (root: Root) => {
    let parent: Root | Element = root
    while (true) {
      const last: RootContent | undefined = [...parent.children]
        .reverse()
        .find((child) => child.type !== 'text' || child.value.trim())
      if (last?.type === 'text') last.value = last.value.replace(/(?:\*{1,3}|`{1,2})$/, '')
      if (last?.type !== 'element' || !/^(p|h[1-6]|[uo]l|li|blockquote)$/.test(last.tagName))
        break
      parent = last
    }
    parent.children.push({
      type: 'element',
      tagName: 'span',
      properties: { className: ['aiCursor'], ariaHidden: 'true' },
      children: [],
    })
  }
}

type AnswerProps = {
  text: string
  state: Turn['state']
  literal: boolean
}

export const CopilotAnswer = memo(function CopilotAnswer({
  text,
  state,
  literal,
}: AnswerProps) {
  const streaming = state === 'active'
  return (
    <>
      <div className="aiAnswer">
        {literal ? (
          <p>{text}</p>
        ) : (
          <Markdown
            components={components}
            remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
            rehypePlugins={streaming ? [streamingCursor] : []}
          >
            {markdownText(text, state)}
          </Markdown>
        )}
      </div>
      {state === 'done' && <CopyButton label="复制回答" text={text} />}
    </>
  )
})
