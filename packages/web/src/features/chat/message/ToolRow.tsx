import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, Copy, FileCode, FileText, Square } from 'lucide-react'
import type { ToolPart, ToolState } from '../../../types'
import { LIGHT_TOOLS } from './constants'
import { basename, dirname, getToolDisplay } from './toolDisplay'

type DisplayStatus = ToolState['status']

function displayStatus(state: ToolState, streaming?: boolean): DisplayStatus {
  if (!streaming && (state.status === 'pending' || state.status === 'running')) return 'stopped'
  return state.status
}

function resolveOutput(part: ToolPart): unknown {
  const state = part.state
  if (state.status === 'completed') return state.output
  if (state.status === 'error') return state.output !== undefined ? state.output : state.error
  return undefined
}

function resolveOutputWithFallback(part: ToolPart): unknown {
  if (part.state.status === 'pending' || part.state.status === 'running') {
    return resolveOutput(part)
  }
  const input = (part.state.input || {}) as Record<string, unknown>
  if (part.name === 'Write' && typeof input.content === 'string' && input.content.length > 0) {
    return input.content
  }
  if (part.name === 'Edit') {
    const oldStr = typeof input.old_string === 'string' ? input.old_string : ''
    const newStr = typeof input.new_string === 'string' ? input.new_string : ''
    if (newStr) return `--- old ---\n${oldStr}\n\n--- new ---\n${newStr}`
    if (oldStr) return oldStr
  }
  return resolveOutput(part)
}

export function ToolRow({
  part,
  streaming,
  compact,
}: {
  part: ToolPart
  streaming?: boolean
  compact?: boolean
}) {
  const [collapsed, setCollapsed] = useState(true)
  const isLight = LIGHT_TOOLS.has(part.name)
  if (isLight) {
    return (
      <InlineTool
        part={part}
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        streaming={streaming}
        compact={compact}
      />
    )
  }
  return (
    <BlockTool
      part={part}
      collapsed={collapsed}
      onToggle={() => setCollapsed((v) => !v)}
      streaming={streaming}
    />
  )
}

/** 当前活动行用的紧凑摘要（不展开结果） */
export function ToolSummaryRow({ part, streaming }: { part: ToolPart; streaming?: boolean }) {
  const status = displayStatus(part.state, streaming)
  const display = getToolDisplay(part.name, part.state.input || {})
  const isPending = status === 'pending' || status === 'running'
  return (
    <span
      data-component="tool-summary-row"
      className="min-w-0 truncate text-[13px] font-medium text-[var(--color-text-muted)]"
    >
      <span data-component="text-shimmer" data-active={isPending ? 'true' : 'false'}>
        {display.title}
        {display.subtitle ? ` · ${display.subtitle}` : ''}
      </span>
    </span>
  )
}

function InlineTool({
  part, collapsed, onToggle, streaming,
}: {
  part: ToolPart
  collapsed: boolean
  onToggle: () => void
  compact?: boolean
  streaming?: boolean
}) {
  const status = displayStatus(part.state, streaming)
  const output = resolveOutput(part)
  const hasResult = output !== undefined
  const display = getToolDisplay(part.name, part.state.input || {})
  const clickable = hasResult
  const isPending = status === 'pending' || status === 'running'
  const isStopped = status === 'stopped'

  return (
    <div data-component="tool-part-wrapper">
      <button
        type="button"
        onClick={clickable ? onToggle : undefined}
        aria-expanded={clickable ? !collapsed : undefined}
        data-component="tool-trigger"
        data-clickable={clickable ? 'true' : undefined}
        className="w-full text-left"
      >
        <div data-slot="basic-tool-tool-trigger-content">
          <div data-slot="basic-tool-tool-info">
            <div data-slot="basic-tool-tool-info-structured">
              <div data-slot="basic-tool-tool-info-main">
                <span data-slot="basic-tool-tool-title">
                  <span
                    data-component="text-shimmer"
                    data-active={isPending ? 'true' : 'false'}
                    className={isStopped ? 'text-[var(--color-text-faint)]' : undefined}
                  >
                    {display.title}
                  </span>
                </span>
                {!isPending && display.subtitle && (
                  <EllipsisWithTooltip
                    slot="basic-tool-tool-subtitle"
                    text={display.subtitle}
                    fullText={display.subtitleFull || display.subtitle}
                  />
                )}
                {!isPending && display.args?.map((arg, i) => (
                  <EllipsisWithTooltip key={i} slot="basic-tool-tool-arg" text={arg} fullText={arg} />
                ))}
              </div>
              {!isPending && hasResult && (
                <span data-slot="basic-tool-tool-action">
                  <ChevronDown
                    size={11}
                    className={`text-[var(--color-text-faint)] transition-transform ${collapsed ? '' : 'rotate-180'}`}
                    aria-hidden
                  />
                </span>
              )}
              {isStopped && (
                <span data-slot="basic-tool-tool-action">
                  <Square size={9} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden />
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
      {!collapsed && hasResult && (
        <ToolOutput result={output} isError={status === 'error'} filePath={display.filePath} />
      )}
    </div>
  )
}

function BlockTool({
  part, collapsed, onToggle, streaming,
}: {
  part: ToolPart
  collapsed: boolean
  onToggle: () => void
  streaming?: boolean
}) {
  const status = displayStatus(part.state, streaming)
  const output = resolveOutputWithFallback(part)
  const hasResult = output !== undefined
  const display = getToolDisplay(part.name, part.state.input || {})
  const isBash = part.name === 'Bash' || part.name === 'RunCommand'
  const bashCommand = isBash
    ? String((part.state.input || {}).command || (part.state.input || {}).cmd || display.subtitleFull || display.subtitle || '')
    : ''
  const clickable = hasResult || (isBash && !!bashCommand)
  const isError = status === 'error'
  const isPending = status === 'pending' || status === 'running'
  const isStopped = status === 'stopped'
  const showSubtitle = !isPending && !!display.subtitle && !(isBash && !collapsed)

  return (
    <div data-component="tool-part-wrapper">
      <button
        type="button"
        onClick={clickable ? onToggle : undefined}
        aria-expanded={clickable ? !collapsed : undefined}
        data-component="tool-trigger"
        data-clickable={clickable ? 'true' : undefined}
        className="w-full text-left"
      >
        <div data-slot="basic-tool-tool-trigger-content">
          <div data-slot="basic-tool-tool-info">
            <div data-slot="basic-tool-tool-info-structured">
              <div data-slot="basic-tool-tool-info-main">
                <span data-slot="basic-tool-tool-title">
                  <span
                    data-component="text-shimmer"
                    data-active={isPending ? 'true' : 'false'}
                    className={isStopped ? 'text-[var(--color-text-faint)]' : undefined}
                  >
                    {display.title}
                  </span>
                </span>
                {showSubtitle && (
                  <EllipsisWithTooltip
                    slot="basic-tool-tool-subtitle"
                    text={display.subtitle!}
                    fullText={display.subtitleFull || display.subtitle!}
                  />
                )}
                {!isPending && display.args?.map((arg, i) => (
                  <EllipsisWithTooltip key={i} slot="basic-tool-tool-arg" text={arg} fullText={arg} />
                ))}
              </div>
              {!isPending && clickable && (
                <span data-slot="basic-tool-tool-action">
                  <ChevronDown
                    size={11}
                    className={`text-[var(--color-text-faint)] transition-transform ${collapsed ? '' : 'rotate-180'}`}
                    aria-hidden
                  />
                </span>
              )}
              {isStopped && (
                <span data-slot="basic-tool-tool-action">
                  <Square size={9} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden />
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
      {!collapsed && isBash && bashCommand && (
        <BashOutput command={bashCommand} output={hasResult ? output : undefined} isError={isError} />
      )}
      {!collapsed && !isBash && hasResult && (
        <ToolOutput result={output} isError={isError} filePath={display.filePath} />
      )}
    </div>
  )
}

function BashOutput({
  command, output, isError,
}: {
  command: string
  output?: unknown
  isError?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const outText = output === undefined
    ? ''
    : typeof output === 'string'
      ? output
      : JSON.stringify(output, null, 2)
  const text = outText ? `$ ${command}\n\n${outText}` : `$ ${command}`

  const handleCopy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  return (
    <div data-component="bash-output">
      <div data-slot="bash-copy">
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? '已复制' : '复制命令与输出'}
          className="flex items-center gap-1 text-[11px] text-[var(--color-text-faint)] hover:text-[var(--color-text-muted)]"
        >
          {copied ? <CheckCircle2 size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <div data-slot="bash-scroll" data-scrollable tabIndex={0} role="region" aria-label="命令输出">
        <pre data-slot="bash-pre">
          <code className={isError ? 'text-[var(--color-state-danger-fg)]' : undefined}>{text}</code>
        </pre>
      </div>
    </div>
  )
}

function ToolOutput({ result, isError, filePath }: { result: unknown; isError?: boolean; filePath?: string }) {
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
  if (filePath) {
    return <FileContent filePath={filePath} text={text} isError={isError} />
  }
  return (
    <div data-component="tool-output" data-scrollable>
      <pre className="font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words">
        <code className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
          {text}
        </code>
      </pre>
    </div>
  )
}

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.json', '.html', '.vue', '.svelte', '.py', '.go', '.rs', '.java'])
const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown'])

function detectKind(filePath: string): 'code' | 'markdown' | 'text' {
  const lower = filePath.toLowerCase()
  for (const ext of CODE_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'code'
  }
  for (const ext of MARKDOWN_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'markdown'
  }
  return 'text'
}

function FileContent({ filePath, text, isError }: { filePath: string; text: string; isError?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const kind = detectKind(filePath)
  const filename = basename(filePath) || filePath
  const directory = dirname(filePath)
  const Icon = kind === 'markdown' ? FileText : FileCode
  const lines = useMemo(() => text.split('\n'), [text])
  const maxLines = 200
  const truncated = !expanded && lines.length > maxLines
  const displayLines = truncated ? lines.slice(0, maxLines) : lines

  const handleCopy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  return (
    <div data-component="file-content" data-kind={kind} data-error={isError ? 'true' : undefined}>
      <div data-slot="file-header">
        <span data-slot="file-icon" aria-hidden>
          <Icon size={12} className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-icon-muted)]'} />
        </span>
        {directory && (
          <span data-slot="file-directory" title={directory}>{directory}/</span>
        )}
        <span data-slot="file-name">{filename}</span>
        <span className="ml-1 shrink-0 text-[10px] text-[var(--color-text-faint)]">
          {lines.length} 行
        </span>
        <button type="button" data-slot="file-copy" onClick={handleCopy} aria-label="复制内容" className="ml-auto">
          <Copy size={11} className={copied ? 'text-[var(--color-state-success-fg)]' : 'text-[var(--color-icon-muted)]'} />
        </button>
      </div>
      <div data-slot="file-body" data-scrollable className={expanded ? 'max-h-[min(70vh,720px)]' : undefined}>
        <pre data-slot="file-pre" className={kind === 'markdown' ? 'whitespace-pre-wrap' : undefined}>
          <code className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
            {displayLines.join('\n')}
          </code>
        </pre>
      </div>
      {(truncated || expanded) && lines.length > maxLines && (
        <button
          type="button"
          className="w-full border-t border-[var(--color-border-muted)] px-3 py-1.5 text-left text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '收起' : `显示全部（共 ${lines.length} 行）`}
        </button>
      )}
    </div>
  )
}

function EllipsisWithTooltip({
  slot, text, fullText,
}: {
  slot: string
  text: string
  fullText: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [tip, setTip] = useState<{ left: number; top: number } | null>(null)
  const [overflows, setOverflows] = useState(false)
  const truncatedByContent = fullText !== text

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, fullText])

  const canTip = truncatedByContent || overflows

  const openTip = () => {
    if (!canTip || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    setTip({ left: rect.left, top: rect.top })
  }

  return (
    <>
      <span
        ref={ref}
        data-slot={slot}
        data-component="tool-param-ellipsis"
        onMouseEnter={openTip}
        onMouseLeave={() => setTip(null)}
      >
        {text}
      </span>
      {tip && canTip && (
        <span
          data-component="tool-param-tooltip"
          role="tooltip"
          style={{ left: tip.left, top: tip.top }}
        >
          {fullText}
        </span>
      )}
    </>
  )
}

export function toolHasError(part: ToolPart, streaming?: boolean): boolean {
  return displayStatus(part.state, streaming) === 'error'
}
