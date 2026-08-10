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
  RotateCw,
  Scaling,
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
import {
  frameKindFor,
  resolvePreviewSize,
  rotateSize,
  toPreviewDevice,
  type DeviceType,
  type PreviewViewport,
} from '../../device'
import { Button } from '../../shared/ui/button.js'
import { Input } from '../../shared/ui/input.js'
import { activateBodyModal, trapModalTab } from '../../shared/ui/modalFocus'
import { CanvasBoard } from './CanvasBoard'
import { frameVersionLabels } from './canvasGeometry'
import { DeviceFrame } from './DeviceFrame'
import { highlightHtml } from './highlight'
import {
  parsePreviewNavigationMessage,
  resolvePreviewNavigationFrame,
  withPreviewReload,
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
  const customWidthRef = useRef<HTMLInputElement | null>(null)
  const [showCode, setShowCode] = useState(false)
  const [viewport, setViewport] = useState<PreviewViewport>({
    kind: 'preset',
    device: toPreviewDevice(frame.deviceType),
  })
  const [customOpen, setCustomOpen] = useState(false)
  const [customDraft, setCustomDraft] = useState(() => {
    const initial = resolvePreviewSize({
      kind: 'preset',
      device: toPreviewDevice(frame.deviceType),
    })
    return { w: String(initial.w), h: String(initial.h) }
  })
  const [customError, setCustomError] = useState('')
  const [source, setSource] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    html?: string
  }>({ status: 'idle' })
  const [iframeLoaded, setIframeLoaded] = useState(false)
  const size = resolvePreviewSize(viewport)
  const sizeLabel = `${size.w} × ${size.h}`
  const fit = useFitToWidth(size)
  const frameKind = frameKindFor(viewport, frame.deviceType, frame.previewFrame)
  const index = frames.findIndex((candidate) => candidate.frameId === frame.frameId)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    return activateBodyModal(dialog)
  }, [])

  useEffect(() => {
    const nextViewport = { kind: 'preset', device: toPreviewDevice(frame.deviceType) } as const
    const nextSize = resolvePreviewSize(nextViewport)
    setViewport(nextViewport)
    setCustomDraft({ w: String(nextSize.w), h: String(nextSize.h) })
    setCustomOpen(false)
    setCustomError('')
  }, [frame.deviceType, frame.frameId])

  useEffect(() => {
    setIframeLoaded(false)
  }, [frame.frameId, reloadKey])

  useEffect(() => {
    setSource({ status: 'idle' })
  }, [frame.contentUrl, reloadKey])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (customOpen) setCustomOpen(false)
        else onClose()
        return
      }
      if (event.target instanceof HTMLInputElement) return
      if (event.key === 'ArrowLeft' && index > 0) onNavigate(frames[index - 1]!.frameId)
      if (event.key === 'ArrowRight' && index < frames.length - 1) onNavigate(frames[index + 1]!.frameId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [customOpen, frames, index, onClose, onNavigate])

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

  const selectPreset = (device: DeviceType) => {
    setViewport({ kind: 'preset', device })
    setCustomOpen(false)
    setCustomError('')
  }

  const toggleCustomEditor = () => {
    if (!customOpen) {
      setCustomDraft({ w: String(size.w), h: String(size.h) })
      setCustomError('')
    }
    setCustomOpen((value) => !value)
  }

  const applyCustomViewport = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = parseCustomDraft(customDraft)
    if (!parsed) {
      setCustomError('请输入有效的宽度和高度')
      requestAnimationFrame(() => customWidthRef.current?.focus())
      return
    }
    const normalized = resolvePreviewSize({ kind: 'custom', ...parsed })
    setViewport({ kind: 'custom', ...normalized })
    setCustomDraft({ w: String(normalized.w), h: String(normalized.h) })
    setCustomError('')
    setCustomOpen(false)
  }

  const rotateViewport = () => {
    const normalized = resolvePreviewSize({ kind: 'custom', ...rotateSize(size) })
    setViewport({ kind: 'custom', ...normalized })
    setCustomDraft({ w: String(normalized.w), h: String(normalized.h) })
    setCustomOpen(false)
    setCustomError('')
  }

  const rotateCustomDraft = () => {
    const current = parseCustomDraft(customDraft) ?? size
    const normalized = resolvePreviewSize({ kind: 'custom', ...rotateSize(current) })
    setCustomDraft({ w: String(normalized.w), h: String(normalized.h) })
    setCustomError('')
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`交互预览 ${frame.title}`}
      tabIndex={-1}
      onKeyDown={(event) => trapModalTab(event.nativeEvent, event.currentTarget)}
      className="canvas-grid fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-contain text-[var(--color-text-base)]"
    >
      <header className="relative z-20 grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 border-b border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 shadow-[var(--elevation-raised)] lg:min-h-14 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode size={15} className="shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
          <span className="min-w-0 truncate text-[13px] font-medium tracking-normal" title={frame.title}>{frame.title}</span>
          {frames.length > 1 ? (
            <div className="flex shrink-0 items-center border-l border-[var(--color-border-base)] pl-1">
              <PreviewIconButton label="上一个 Frame" disabled={index <= 0} onClick={() => onNavigate(frames[index - 1]!.frameId)}><ChevronLeft size={14} aria-hidden="true" /></PreviewIconButton>
              <span className="min-w-10 text-center text-[10px] tabular-nums tracking-normal text-[var(--color-text-faint)]">{index + 1} / {frames.length}</span>
              <PreviewIconButton label="下一个 Frame" disabled={index >= frames.length - 1} onClick={() => onNavigate(frames[index + 1]!.frameId)}><ChevronRight size={14} aria-hidden="true" /></PreviewIconButton>
            </div>
          ) : null}
        </div>
        {!showCode ? (
          <div className="order-3 col-span-2 flex max-w-full items-center justify-self-center rounded-[var(--radius-lg)] border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] p-1 shadow-[var(--elevation-raised)] lg:order-none lg:col-span-1">
            <PreviewDeviceChoice label="桌面端" active={viewport.kind === 'preset' && viewport.device === 'desktop'} onClick={() => selectPreset('desktop')}><Monitor size={14} aria-hidden="true" /></PreviewDeviceChoice>
            <PreviewDeviceChoice label="移动端" active={viewport.kind === 'preset' && viewport.device === 'mobile'} onClick={() => selectPreset('mobile')}><Smartphone size={14} aria-hidden="true" /></PreviewDeviceChoice>
            <PreviewDeviceChoice label="平板" active={viewport.kind === 'preset' && viewport.device === 'tablet'} onClick={() => selectPreset('tablet')}><Tablet size={14} aria-hidden="true" /></PreviewDeviceChoice>
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--color-border-base)]" aria-hidden="true" />
            <div className="relative">
              <Button
                type="button"
                variant="ghost"
                size="small"
                id="custom-viewport-trigger"
                aria-controls="custom-viewport-panel"
                aria-expanded={customOpen}
                aria-haspopup="dialog"
                onClick={toggleCustomEditor}
                className={`h-7 gap-1 rounded-[var(--radius-md)] px-2 text-[11px] tracking-normal ${
                  viewport.kind === 'custom' || customOpen
                    ? 'bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)] hover:bg-[var(--color-grey-900)]'
                    : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
                }`}
              >
                <Scaling size={13} aria-hidden="true" />
                自定义
              </Button>
              {customOpen ? (
                <>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label="关闭自定义尺寸面板"
                    onClick={() => setCustomOpen(false)}
                    className="fixed inset-0 z-20 cursor-default"
                  />
                  <form
                    id="custom-viewport-panel"
                    role="dialog"
                    aria-label="自定义预览尺寸"
                    aria-labelledby="custom-viewport-trigger"
                    noValidate
                    onSubmit={applyCustomViewport}
                    className="fixed left-1/2 top-[6.5rem] z-30 w-[min(18rem,calc(100vw-1rem))] -translate-x-1/2 rounded-[var(--radius-lg)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-3 text-[var(--color-text-base)] shadow-[var(--elevation-overlay)] sm:absolute sm:top-10"
                  >
                    <div className="mb-3">
                      <div className="text-[12px] font-medium tracking-normal">视口尺寸</div>
                      <div className="mt-0.5 text-[10px] tracking-normal text-[var(--color-text-faint)]">宽 200–3840 px · 高 200–2160 px</div>
                    </div>
                    <div className="grid grid-cols-[1fr_auto_1fr_auto] items-end gap-2">
                      <label className="min-w-0 text-[10px] tracking-normal text-[var(--color-text-muted)]" htmlFor="preview-width">
                        宽度
                        <Input
                          ref={customWidthRef}
                          id="preview-width"
                          name="preview-width"
                          type="number"
                          inputMode="numeric"
                          autoComplete="off"
                          min={200}
                          max={3840}
                          step={1}
                          value={customDraft.w}
                          aria-invalid={Boolean(customError)}
                          aria-describedby="custom-viewport-error"
                          onChange={(event) => setCustomDraft((current) => ({ ...current, w: event.target.value }))}
                          className="mt-1 h-8 px-2 text-[12px] tabular-nums"
                        />
                      </label>
                      <span className="pb-1.5 text-[12px] text-[var(--color-text-faint)]" aria-hidden="true">×</span>
                      <label className="min-w-0 text-[10px] tracking-normal text-[var(--color-text-muted)]" htmlFor="preview-height">
                        高度
                        <Input
                          id="preview-height"
                          name="preview-height"
                          type="number"
                          inputMode="numeric"
                          autoComplete="off"
                          min={200}
                          max={2160}
                          step={1}
                          value={customDraft.h}
                          aria-invalid={Boolean(customError)}
                          aria-describedby="custom-viewport-error"
                          onChange={(event) => setCustomDraft((current) => ({ ...current, h: event.target.value }))}
                          className="mt-1 h-8 px-2 text-[12px] tabular-nums"
                        />
                      </label>
                      <PreviewIconButton label="交换宽高" onClick={rotateCustomDraft} className="mb-0.5 border border-[var(--color-border-base)]">
                        <RotateCw size={13} aria-hidden="true" />
                      </PreviewIconButton>
                    </div>
                    <div id="custom-viewport-error" className="mt-2 min-h-4 text-[10px] tracking-normal text-[var(--color-state-danger-fg)]" aria-live="polite">{customError}</div>
                    <Button type="submit" variant="contrast" className="mt-1 h-8 w-full">
                      应用尺寸
                    </Button>
                  </form>
                </>
              ) : null}
            </div>
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--color-border-base)]" aria-hidden="true" />
            <output className="hidden min-w-[74px] px-1 text-center text-[10px] tabular-nums tracking-normal text-[var(--color-text-faint)] sm:block" aria-label={`当前尺寸 ${sizeLabel}`}>{sizeLabel}</output>
            <PreviewIconButton label="交换当前宽高" onClick={rotateViewport}><RotateCw size={13} aria-hidden="true" /></PreviewIconButton>
          </div>
        ) : null}
        <div className="flex shrink-0 items-center justify-self-end lg:col-start-3">
          <PreviewIconButton label="刷新" onClick={onReload}><RefreshCw size={14} aria-hidden="true" /></PreviewIconButton>
          <PreviewIconButton label={showCode ? '查看预览' : '查看源码'} active={showCode} onClick={() => {
            setCustomOpen(false)
            setShowCode((value) => !value)
          }}>{showCode ? <Check size={14} aria-hidden="true" /> : <Code2 size={14} aria-hidden="true" />}</PreviewIconButton>
          <PreviewIconButton label="下载 HTML" onClick={() => void downloadSource()}><Download size={14} aria-hidden="true" /></PreviewIconButton>
          <PreviewIconButton label="在新窗口打开" onClick={() => window.open(frame.contentUrl, '_blank', 'noopener,noreferrer')}><ExternalLink size={14} aria-hidden="true" /></PreviewIconButton>
          <span className="mx-1 h-4 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
          <PreviewIconButton label="关闭" onClick={onClose}><X size={15} aria-hidden="true" /></PreviewIconButton>
        </div>
      </header>
      {showCode ? (
        <div className="min-h-0 flex-1 overflow-auto bg-[var(--color-bg-deep)] p-3 sm:p-6">
          {source.status === 'ready' ? (
            <pre className="mx-auto max-w-6xl overflow-auto rounded-[var(--radius-lg)] border border-white/10 bg-[#111113] p-5 text-[12px] leading-relaxed text-white/80 shadow-[0_20px_60px_rgba(0,0,0,0.3)]"><code dangerouslySetInnerHTML={{ __html: highlightHtml(source.html ?? '') }} /></pre>
          ) : source.status === 'error' ? (
            <div className="text-center text-[12px] text-[var(--color-state-danger-fg)]">源码加载失败，请刷新后重试</div>
          ) : (
            <div className="flex justify-center"><Loader2 className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" size={18} aria-label="加载源码" /></div>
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
              <DeviceFrame kind={frameKind} title={frame.title} sizeLabel={sizeLabel}>
                <div className="relative" style={{ width: size.w, height: size.h }}>
                  <iframe
                    ref={iframeRef}
                    key={`${frame.frameId}-${reloadKey}`}
                    src={withPreviewReload(frame.contentUrl, reloadKey)}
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

function PreviewDeviceChoice({ label, active, onClick, children }: {
  label: string
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`h-7 w-8 rounded-[var(--radius-md)] ${
        active
          ? 'bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)] hover:bg-[var(--color-grey-900)]'
          : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
      }`}
    >
      {children}
    </Button>
  )
}

function PreviewIconButton({
  label,
  onClick,
  children,
  className = '',
  active = false,
  disabled = false,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  className?: string
  active?: boolean
  disabled?: boolean
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
      disabled={disabled}
      onClick={onClick}
      className={`h-8 w-8 rounded-[var(--radius-md)] text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)] focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-0 ${active ? 'bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)]' : ''} ${className}`}
    >
      {children}
    </Button>
  )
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

function parseCustomDraft(draft: { w: string; h: string }): { w: number; h: number } | null {
  if (!draft.w.trim() || !draft.h.trim()) return null
  const w = Number(draft.w)
  const h = Number(draft.h)
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null
  return { w, h }
}
