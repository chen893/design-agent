import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  FileCode,
  Layers,
  ListChecks,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react'
import type {
  CanvasHistoryState,
  CanvasMutationCommand,
  CanvasOperationResult,
} from '@design-agent/shared'
import { PREVIEW_NAVIGATION_ACK_TYPE } from '@design-agent/shared'
import type {
  CanvasFrame,
  CanvasGenerationBatch,
  CanvasSection,
} from '../../types'
import { DEVICE_SIZES, frameKindFor, toPreviewDevice, type PreviewViewport } from '../../device'
import { activateBodyModal, trapModalTab } from '../../shared/ui/modalFocus'
import { CanvasBoard } from './CanvasBoard'
import { frameVersionLabels } from './canvasGeometry'
import { DeviceFrame } from './DeviceFrame'
import { highlightHtml } from './highlight'
import {
  parsePreviewNavigationMessage,
  resolvePreviewNavigationFrame,
} from './preview-navigation'
import { useFitToWidth } from './useFitToWidth'

interface Props {
  frames: CanvasFrame[]
  sections: CanvasSection[]
  generations: CanvasGenerationBatch[]
  selectedFrameIds: ReadonlySet<string>
  selectedSectionIds: ReadonlySet<string>
  history: CanvasHistoryState
  onSelectionChange: (frameIds: ReadonlySet<string>) => void
  onSectionSelectionChange: (sectionIds: ReadonlySet<string>) => void
  onCommand: (command: CanvasMutationCommand) => Promise<CanvasOperationResult>
  onHistory: (action: 'undo' | 'redo') => Promise<CanvasOperationResult>
  isRunning?: boolean
  focused?: boolean
  onFocusedChange?: (focused: boolean) => void
  onCloseMobile?: () => void
}

type DoneFrame = Extract<CanvasFrame, { status: 'done' }>

export function PreviewCanvas({
  frames,
  sections,
  generations,
  selectedFrameIds,
  selectedSectionIds,
  history,
  onSelectionChange,
  onSectionSelectionChange,
  onCommand,
  onHistory,
  isRunning,
  focused = false,
  onFocusedChange,
  onCloseMobile,
}: Props) {
  const [reloadKey, setReloadKey] = useState(0)
  const [previewFrameId, setPreviewFrameId] = useState<string | null>(null)
  const [multiSelect, setMultiSelect] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const visibleFrames = useMemo(
    () => frames.filter((frame) => frame.status !== 'archived'),
    [frames],
  )
  const visibleSections = useMemo(() => sections.filter((section) => (
    visibleFrames.some((frame) => frame.sectionId === section.sectionId)
  )), [sections, visibleFrames])
  const doneFrames = visibleFrames.filter((frame): frame is DoneFrame => frame.status === 'done')
  const versionLabels = useMemo(() => frameVersionLabels(frames), [frames])
  const previewFrame = previewFrameId
    ? doneFrames.find((frame) => frame.frameId === previewFrameId) ?? null
    : null
  const activeGenerationCount = generations.filter((generation) => (
    generation.state === 'planning'
    || generation.state === 'awaiting_confirmation'
    || generation.state === 'accepted'
    || generation.state === 'generating'
    || generation.state === 'publishing'
  )).length

  useEffect(() => {
    const existing = new Set(visibleFrames.map((frame) => frame.frameId))
    const next = new Set([...selectedFrameIds].filter((frameId) => existing.has(frameId)))
    if (next.size !== selectedFrameIds.size) onSelectionChange(next)
  }, [onSelectionChange, selectedFrameIds, visibleFrames])

  useEffect(() => {
    const existing = new Set(visibleSections.map((section) => section.sectionId))
    const next = new Set([...selectedSectionIds].filter((sectionId) => existing.has(sectionId)))
    if (next.size !== selectedSectionIds.size) onSectionSelectionChange(next)
  }, [onSectionSelectionChange, selectedSectionIds, visibleSections])

  const selectedCount = selectedFrameIds.size + selectedSectionIds.size
  const status = [
    `${visibleFrames.length} 个 Frame`,
    visibleSections.length ? `${visibleSections.length} 个分组` : '',
    selectedCount ? `已选 ${selectedCount}` : '',
    activeGenerationCount ? `${activeGenerationCount} 个任务进行中` : '',
  ].filter(Boolean).join(' · ')

  return (
    <div ref={rootRef} tabIndex={-1} className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--color-bg-deep)] outline-none">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Layers size={13} className="shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
          <span className="truncate text-[12px] font-medium tabular-nums text-[var(--color-text-muted)]">
            {visibleFrames.length ? status : '画布'}
          </span>
          {isRunning && activeGenerationCount > 0 ? (
            <Loader2 size={11} className="shrink-0 animate-spin text-[var(--color-accent)] motion-reduce:animate-none" aria-label="生成中" />
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {visibleFrames.length ? (
            <IconButton
              label={multiSelect ? '退出多选' : '多选'}
              active={multiSelect}
              onClick={() => setMultiSelect((value) => !value)}
            >
              <ListChecks size={13} />
            </IconButton>
          ) : null}
          {onFocusedChange ? (
            <div className="hidden lg:block">
              <IconButton
                label={focused ? '退出画布专注模式' : '展开画布'}
                active={focused}
                onClick={() => onFocusedChange(!focused)}
              >
                {focused ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </IconButton>
            </div>
          ) : null}
          {visibleFrames.length ? (
            <IconButton label="重新加载预览" onClick={() => setReloadKey((value) => value + 1)}>
              <RefreshCw size={13} />
            </IconButton>
          ) : null}
          {onCloseMobile ? (
            <IconButton label="关闭画布" onClick={onCloseMobile} className="md:hidden">
              <X size={14} />
            </IconButton>
          ) : null}
        </div>
      </header>

      {visibleFrames.length === 0 ? (
        <EmptyCanvas isRunning={Boolean(isRunning)} activeGenerationCount={activeGenerationCount} />
      ) : (
        <CanvasBoard
          key={visibleFrames[0]?.sessionId}
          frames={visibleFrames}
          sections={visibleSections}
          versionLabels={versionLabels}
          selectedFrameIds={selectedFrameIds}
          selectedSectionIds={selectedSectionIds}
          reloadKey={reloadKey}
          history={history}
          backgrounded={Boolean(previewFrame)}
          multiSelect={multiSelect}
          focusMode={focused}
          onSelectionChange={onSelectionChange}
          onSectionSelectionChange={onSectionSelectionChange}
          onOpenFrame={setPreviewFrameId}
          onCommand={onCommand}
          onHistory={onHistory}
        />
      )}

      {previewFrame ? createPortal(
        <FramePreview
          key={previewFrame.frameId}
          frame={previewFrame}
          frames={doneFrames}
          reloadKey={reloadKey}
          onReload={() => setReloadKey((value) => value + 1)}
          onNavigate={setPreviewFrameId}
          onClose={() => {
            setPreviewFrameId(null)
            requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }))
          }}
        />,
        document.body,
      ) : null}
    </div>
  )
}

function EmptyCanvas({ isRunning, activeGenerationCount }: {
  isRunning: boolean
  activeGenerationCount: number
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
      {isRunning || activeGenerationCount ? (
        <Loader2 size={18} className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" aria-label="正在生成" />
      ) : (
        <Layers size={22} className="text-[var(--color-text-faint)]" aria-hidden="true" />
      )}
      <div className="mt-3 text-[14px] font-medium text-[var(--color-text-base)]">
        {isRunning ? '正在规划设计稿' : '画布待命'}
      </div>
    </div>
  )
}

function FramePreview({ frame, frames, reloadKey, onReload, onNavigate, onClose }: {
  frame: DoneFrame
  frames: DoneFrame[]
  reloadKey: number
  onReload: () => void
  onNavigate: (frameId: string) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [showCode, setShowCode] = useState(false)
  const [viewport, setViewport] = useState<PreviewViewport>({
    kind: 'preset',
    device: toPreviewDevice(frame.deviceType),
  })
  const [source, setSource] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    html?: string
  }>({ status: 'idle' })
  const [iframeLoaded, setIframeLoaded] = useState(false)
  const device = viewport.kind === 'preset' ? viewport.device : toPreviewDevice(frame.deviceType)
  const size = viewport.kind === 'preset' ? DEVICE_SIZES[device] : { w: viewport.w, h: viewport.h }
  const fit = useFitToWidth(size)
  const frameKind = frameKindFor(viewport, frame.deviceType, frame.previewFrame)
  const index = frames.findIndex((candidate) => candidate.frameId === frame.frameId)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    return activateBodyModal(dialog)
  }, [])

  useEffect(() => {
    setViewport({ kind: 'preset', device: toPreviewDevice(frame.deviceType) })
    setIframeLoaded(false)
  }, [frame.deviceType, frame.frameId, reloadKey])

  useEffect(() => {
    setSource({ status: 'idle' })
  }, [frame.contentUrl, reloadKey])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'ArrowLeft' && index > 0) onNavigate(frames[index - 1]!.frameId)
      if (event.key === 'ArrowRight' && index < frames.length - 1) onNavigate(frames[index + 1]!.frameId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [frames, index, onClose, onNavigate])

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const message = parsePreviewNavigationMessage(event.data)
      if (!message) return
      const target = resolvePreviewNavigationFrame(frames, frame, message)
      event.source?.postMessage({
        type: PREVIEW_NAVIGATION_ACK_TYPE,
        requestId: message.requestId,
        handled: Boolean(target),
      }, { targetOrigin: '*' })
      if (target) onNavigate(target.frameId)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frame, frames, onNavigate])

  useEffect(() => {
    if (!showCode || source.status !== 'idle') return
    const controller = new AbortController()
    setSource({ status: 'loading' })
    fetch(frame.contentUrl, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.text()
      })
      .then((html) => setSource({ status: 'ready', html }))
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return
        setSource({ status: 'error' })
      })
    return () => controller.abort()
  }, [frame.contentUrl, showCode, source.status])

  const downloadSource = async () => {
    const response = await fetch(frame.contentUrl)
    if (!response.ok) return
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${safeFilename(frame.title)}.html`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`交互预览 ${frame.title}`}
      tabIndex={-1}
      onKeyDown={(event) => trapModalTab(event.nativeEvent, event.currentTarget)}
      className="canvas-grid fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-contain"
    >
      <div className="relative z-10 flex shrink-0 flex-wrap items-center gap-2 p-2 sm:h-14 sm:flex-nowrap sm:gap-3 sm:px-3 sm:py-0">
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-2 shadow-[var(--elevation-raised)] sm:max-w-[40vw]">
          <FileCode size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate text-[12px] font-medium">{frame.title}</span>
          {frames.length > 1 ? (
            <>
              <IconButton label="上一个 Frame" disabled={index <= 0} onClick={() => onNavigate(frames[index - 1]!.frameId)}><ChevronLeft size={14} /></IconButton>
              <span className="text-[10px] tabular-nums text-[var(--color-text-faint)]">{index + 1}/{frames.length}</span>
              <IconButton label="下一个 Frame" disabled={index >= frames.length - 1} onClick={() => onNavigate(frames[index + 1]!.frameId)}><ChevronRight size={14} /></IconButton>
            </>
          ) : null}
        </div>
        {!showCode ? (
          <div className="order-3 mx-auto flex h-9 w-full items-center justify-center border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-1 shadow-[var(--elevation-raised)] sm:absolute sm:left-1/2 sm:order-none sm:w-auto sm:-translate-x-1/2">
            <DeviceChoice label="桌面端" active={device === 'desktop'} onClick={() => setViewport({ kind: 'preset', device: 'desktop' })}><Monitor size={14} /></DeviceChoice>
            <DeviceChoice label="移动端" active={device === 'mobile'} onClick={() => setViewport({ kind: 'preset', device: 'mobile' })}><Smartphone size={14} /></DeviceChoice>
            <DeviceChoice label="平板" active={device === 'tablet'} onClick={() => setViewport({ kind: 'preset', device: 'tablet' })}><Tablet size={14} /></DeviceChoice>
          </div>
        ) : null}
        <div className="ml-auto flex h-9 shrink-0 items-center border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-1 shadow-[var(--elevation-raised)]">
          <IconButton label="刷新" onClick={onReload}><RefreshCw size={14} /></IconButton>
          <IconButton label={showCode ? '查看预览' : '查看源码'} active={showCode} onClick={() => setShowCode((value) => !value)}>{showCode ? <Check size={14} /> : <Code2 size={14} />}</IconButton>
          <IconButton label="下载 HTML" onClick={() => void downloadSource()}><Download size={14} /></IconButton>
          <IconButton label="在新窗口打开" onClick={() => window.open(frame.contentUrl, '_blank', 'noopener,noreferrer')}><ExternalLink size={14} /></IconButton>
          <IconButton label="关闭" onClick={onClose}><X size={15} /></IconButton>
        </div>
      </div>
      {showCode ? (
        <div className="min-h-0 flex-1 overflow-auto p-6">
          {source.status === 'ready' ? (
            <pre className="mx-auto max-w-6xl overflow-auto bg-[var(--color-bg-base)] p-5 text-[12px] leading-relaxed"><code dangerouslySetInnerHTML={{ __html: highlightHtml(source.html ?? '') }} /></pre>
          ) : source.status === 'error' ? (
            <div className="text-center text-[12px] text-[var(--color-state-danger-fg)]">源码加载失败，请刷新后重试</div>
          ) : (
            <div className="flex justify-center"><Loader2 className="animate-spin motion-reduce:animate-none" size={18} aria-label="加载源码" /></div>
          )}
        </div>
      ) : (
        <div ref={fit.containerRef} className="flex min-h-0 flex-1 overflow-auto overscroll-contain p-3 sm:p-8">
          <div
            className="m-auto shrink-0"
            style={{ width: fit.scaledSize.width, height: fit.scaledSize.height }}
          >
            <div
              ref={fit.contentRef}
              className="w-max origin-top-left"
              style={{ transform: `scale(${fit.zoom})` }}
            >
              <DeviceFrame kind={frameKind} title={frame.title}>
                <div className="relative" style={{ width: size.w, height: size.h }}>
                  <iframe
                    ref={iframeRef}
                    key={`${frame.frameId}-${reloadKey}`}
                    src={withReload(frame.contentUrl, reloadKey)}
                    onLoad={() => setIframeLoaded(true)}
                    className="h-full w-full border-0"
                    sandbox="allow-scripts allow-forms allow-popups"
                    title={frame.title}
                  />
                  {!iframeLoaded ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-[var(--color-bg-base)]"><Loader2 size={18} className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" aria-label="加载预览" /></div>
                  ) : null}
                </div>
              </DeviceFrame>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function DeviceChoice({ label, active, onClick, children }: {
  label: string
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return <button type="button" title={label} aria-label={label} aria-pressed={active} onClick={onClick} className={`flex h-7 w-8 items-center justify-center focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${active ? 'bg-[var(--alpha-dark-8)] text-[var(--color-text-base)]' : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)]'}`}>{children}</button>
}

function IconButton({ label, onClick, children, className = '', active = false, disabled = false }: {
  label: string
  onClick: () => void
  children: React.ReactNode
  className?: string
  active?: boolean
  disabled?: boolean
}) {
  return <button type="button" title={label} aria-label={label} aria-pressed={active || undefined} disabled={disabled} onClick={onClick} className={`flex h-9 w-9 items-center justify-center text-[var(--color-text-faint)] transition-colors hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:opacity-30 ${active ? 'bg-[var(--alpha-dark-8)] text-[var(--color-text-base)]' : ''} ${className}`}>{children}</button>
}

function safeFilename(title: string): string {
  return title.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'design'
}

function withReload(contentUrl: string, reloadKey: number): string {
  if (!reloadKey || contentUrl.startsWith('data:')) return contentUrl
  return `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}reload=${reloadKey}`
}
