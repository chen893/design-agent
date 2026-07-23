import { useState, useMemo, useEffect, useRef, memo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  Monitor, Smartphone, Tablet, RefreshCw, ExternalLink, Code2, Eye,
  ZoomIn, ZoomOut, Maximize2, Copy, Check, Loader2, AlertCircle, FileCode,
  Plus, Minus, Layers, X, FolderOpen, FileText, ChevronLeft, ChevronRight,
  Download, HelpCircle, MessageSquarePlus,
} from 'lucide-react'
import type { CanvasPage, ChatSession, DesignDeviceType } from '../../types'
import { isHtmlSkeletonOrEmpty } from '@design-agent/shared'
import { api } from '../../shared/api/client'
import { usePanZoom } from './usePanZoom'
import { useFitToWidth } from './useFitToWidth'
import { DeviceFrame } from './DeviceFrame'
import {
  DEVICE_SIZES,
  type PreviewViewport,
  cardAspectFor,
  frameKindFor,
  resolvePreviewSize,
  toPreviewDevice,
} from '../../device'
import { highlightHtml } from './highlight'
import { injectPreviewBase } from './preview-base'

interface Props {
  html: string
  canvasPages?: CanvasPage[]
  isRunning?: boolean
  session?: ChatSession | null
  onPreviewChange?: (html: string) => void
  onCloseMobile?: () => void
  onAddToConversation?: (page: CanvasPage) => void
}

function isEmptyHtml(html: string | undefined): boolean {
  return isHtmlSkeletonOrEmpty(html)
}

const CARD_GAP_X = 48
const CARD_GAP_Y = 48

export function PreviewCanvas({ html, canvasPages, isRunning, session, onPreviewChange, onCloseMobile, onAddToConversation }: Props) {
  const [reloadKey, setReloadKey] = useState(0)
  const [fullscreenPageId, setFullscreenPageId] = useState<string | null>(null)
  const [adHocPage, setAdHocPage] = useState<CanvasPage | null>(null)
  const [showCode, setShowCode] = useState(false)

  const pages = canvasPages ?? []
  const hasCanvas = pages.length > 0

  // 稳定引用：保证下方 CanvasPageCard 的 memo 在全屏开关等重渲时仍然生效
  const handleReload = useCallback(() => setReloadKey(k => k + 1), [])

  useEffect(() => {
    setFullscreenPageId(null)
    setAdHocPage(null)
  }, [session?.id])

  const viewablePages = pages.filter(p => p.status === 'done' && p.html)
  const fullscreenPage = fullscreenPageId
    ? viewablePages.find(p => p.pageId === fullscreenPageId)
      ?? (adHocPage?.pageId === fullscreenPageId ? adHocPage : null)
    : null
  const fullscreenIndex = fullscreenPage
    ? viewablePages.findIndex(p => p.pageId === fullscreenPage.pageId)
    : -1

  function navigateFullscreen(offset: number) {
    if (fullscreenIndex < 0) return
    const next = viewablePages[fullscreenIndex + offset]
    if (next) setFullscreenPageId(next.pageId)
  }

  function handleOpenFile(path: string, content: string) {
    if (!hasCanvas) {
      onPreviewChange?.(content)
      return
    }
    const rel = path.replace('/workspace/', '')
    const match = viewablePages.find(p => p.path === rel || p.pageId === rel.replace(/\.html$/, ''))
    if (match) {
      setFullscreenPageId(match.pageId)
      return
    }
    const projectDevice = pages.find(p => p.deviceType)?.deviceType
    const page: CanvasPage = {
      pageId: `file:${path}`,
      title: rel,
      status: 'done',
      html: content,
      path: rel,
      deviceType: projectDevice,
      timestamp: Date.now(),
    }
    setAdHocPage(page)
    setFullscreenPageId(page.pageId)
  }

  const fullscreenNode = fullscreenPage && createPortal(
    <FullscreenPreview
      page={fullscreenPage}
      pageIndex={fullscreenIndex}
      pageCount={viewablePages.length}
      onPrev={() => navigateFullscreen(-1)}
      onNext={() => navigateFullscreen(1)}
      reloadKey={reloadKey}
      onReload={() => setReloadKey(k => k + 1)}
      onClose={() => setFullscreenPageId(null)}
      sessionId={session?.id}
    />,
    document.body,
  )

  if (hasCanvas) {
    return (
      <CanvasShell onCloseMobile={onCloseMobile} session={session} onOpenFile={handleOpenFile}>
        <InfiniteCanvas
          pages={pages}
          reloadKey={reloadKey}
          onReload={handleReload}
          onOpenPage={setFullscreenPageId}
          sessionId={session?.id}
          onAddToConversation={onAddToConversation}
          backgrounded={!!fullscreenPage}
        />
        {fullscreenNode}
      </CanvasShell>
    )
  }

  if (!html) {
    return (
      <CanvasShell onCloseMobile={onCloseMobile} session={session} onOpenFile={handleOpenFile}>
        <EmptyState isRunning={isRunning} />
        {fullscreenNode}
      </CanvasShell>
    )
  }

  return (
    <CanvasShell onCloseMobile={onCloseMobile} session={session} onOpenFile={handleOpenFile}>
      <SinglePreview
        html={html}
        pagePath={pages[0]?.path}
        deviceType={pages[0]?.deviceType}
        showCode={showCode}
        onToggleCode={() => setShowCode(!showCode)}
        reloadKey={reloadKey}
        onReload={handleReload}
        sessionId={session?.id}
      />
      {fullscreenNode}
    </CanvasShell>
  )
}

function openHtmlInNewTab(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  window.open(url, '_blank')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function downloadHtml(html: string, filename: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.html') ? filename : `${filename}.html`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function tbBtnClass(dark: boolean, active = false) {
  if (dark) {
    return `rounded-md p-1.5 transition-colors ${
      active ? 'bg-[var(--alpha-light-12)] text-[var(--color-text-contrast)]' : 'text-[var(--color-text-contrast)]/60 hover:bg-[var(--alpha-light-8)] hover:text-[var(--color-text-contrast)]'
    }`
  }
  return `rounded-md p-1.5 transition-colors ${
    active
      ? 'bg-[var(--alpha-dark-8)] text-[var(--color-text-base)]'
      : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
  }`
}

function TbDivider({ dark }: { dark: boolean }) {
  return <div className={`mx-1 h-4 w-px ${dark ? 'bg-white/15' : 'bg-[var(--color-border-base)]'}`} aria-hidden="true" />
}

// ============================================================================
// 画布外壳
// ============================================================================

function CanvasShell({ children, onCloseMobile, session, onOpenFile }: {
  children: React.ReactNode
  onCloseMobile?: () => void
  session?: ChatSession | null
  onOpenFile: (path: string, content: string) => void
}) {
  const [showFiles, setShowFiles] = useState(false)
  const [files, setFiles] = useState<string[]>([])

  async function loadFiles() {
    if (!session) return
    try {
      const list = await api.getWorkspaceFiles(session.id, '/workspace')
      setFiles(list)
    } catch { /* ignore */ }
  }

  async function handleFileClick(path: string) {
    if (!session) return
    try {
      const content = await api.readFile(session.id, path)
      onOpenFile(path, content)
      setShowFiles(false)
    } catch { /* ignore */ }
  }

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--color-bg-deep)]">
      {children}
      {onCloseMobile && (
        <button
          onClick={onCloseMobile}
          className="absolute right-3 top-3 z-40 flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)] md:hidden"
          title="关闭预览"
          aria-label="关闭预览"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
      {session && (
        <div className="absolute bottom-4 left-4 z-30">
          <button
            onClick={() => { setShowFiles(!showFiles); if (!showFiles) loadFiles() }}
            className={`flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)] transition-colors duration-200 ${showFiles ? 'text-[var(--color-text-accent)]' : 'text-[var(--color-text-faint)] hover:text-[var(--color-text-base)]'}`}
            title="生成文件"
            aria-label="查看生成文件"
            aria-expanded={showFiles}
            aria-haspopup="true"
          >
            <FolderOpen size={15} aria-hidden="true" />
          </button>
          {showFiles && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowFiles(false)} aria-hidden="true" />
              <div className="absolute bottom-12 left-0 z-20 max-h-80 w-64 overflow-y-auto overscroll-contain rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)]" role="listbox" aria-label="生成文件列表">
                <div className="border-b border-[var(--color-border-muted)] px-3 py-2 text-[13px] font-medium text-[var(--color-text-faint)]">
                  生成文件 ({files.length})
                </div>
                {files.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-[var(--color-text-faint)]">暂无文件</div>
                ) : files.map((f) => {
                  const isHtml = f.endsWith('.html')
                  const name = f.replace('/workspace/', '')
                  if (!isHtml) {
                    return (
                      <div
                        key={f}
                        className="flex w-full cursor-default items-center gap-2 border-b border-[var(--color-border-muted)] px-3 py-2 text-left text-[13px] text-[var(--color-text-faint)] last:border-0"
                        title="暂不支持预览此类型文件"
                      >
                        <FileText size={12} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">{name}</span>
                      </div>
                    )
                  }
                  return (
                    <button
                      key={f}
                      onClick={() => handleFileClick(f)}
                      className="flex w-full items-center gap-2 border-b border-[var(--color-border-muted)] px-3 py-2 text-left text-[13px] last:border-0 hover:bg-[var(--alpha-dark-4)]"
                      title="打开预览"
                    >
                      <Code2 size={12} className="shrink-0 text-[var(--color-state-info-fg)]" aria-hidden="true" />
                      <span className="truncate">{name}</span>
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ============================================================================
// 无限画布
// ============================================================================

function InfiniteCanvas({
  pages, reloadKey, onReload, onOpenPage, sessionId, onAddToConversation, backgrounded,
}: {
  pages: CanvasPage[]
  reloadKey: number
  onReload: () => void
  onOpenPage: (pageId: string) => void
  sessionId?: string
  onAddToConversation?: (page: CanvasPage) => void
  /** 全屏预览打开时为 true：隐藏背景画布（停掉缩略 iframe 的绘制开销，不卸载、不丢状态） */
  backgrounded?: boolean
}) {
  const panZoom = usePanZoom()
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [contentSize, setContentSize] = useState({ width: 0, height: 0 })
  const [showHelp, setShowHelp] = useState(false)

  const generatingCount = pages.filter(p => p.status === 'generating').length
  const errorCount = pages.filter(p => p.status === 'error').length
  const doneCount = pages.filter(p => p.status === 'done').length

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setContentSize({ width: rect.width, height: rect.height })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [pages.length])

  useEffect(() => {
    if (contentSize.width > 0 && contentSize.height > 0 && pages.length > 0 && !panZoom.hasUserInteracted()) {
      panZoom.fitTo(contentSize.width, contentSize.height)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentSize, pages.length])

  const statusText = [
    `${pages.length} 个页面`,
    generatingCount > 0 ? `${doneCount}/${pages.length} 完成` : '',
    errorCount > 0 ? `${errorCount} 失败` : '',
  ].filter(Boolean).join(' · ')

  return (
    <div
      className="flex flex-1 flex-col bg-[var(--color-bg-deep)]"
      style={backgrounded ? { visibility: 'hidden' } : undefined}
      aria-hidden={backgrounded || undefined}
    >
      <div className="flex h-12 items-center justify-between border-b border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Layers size={14} className="shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
          <span className="truncate text-[13px] font-medium text-[var(--color-text-muted)]">{statusText}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onReload}
            className={tbBtnClass(false)}
            title="重新加载所有页面"
            aria-label="重新加载所有页面"
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        <div
          ref={panZoom.containerRef}
          className={`absolute inset-0 canvas-grid select-none ${panZoom.isPanning ? 'cursor-grabbing' : 'cursor-grab'}`}
          style={{ touchAction: 'none' }}
          {...panZoom.panHandlers}
        >
          <div
            className="absolute top-0 left-0 origin-top-left will-change-transform"
            style={{ transform: panZoom.transform, touchAction: 'none' }}
          >
            <div ref={wrapRef} className="flex flex-col p-16" style={{ gap: CARD_GAP_Y }}>
              <PageGridRow
                pages={pages}
                reloadKey={reloadKey}
                onOpenPage={onOpenPage}
                sessionId={sessionId}
                onAddToConversation={onAddToConversation}
              />
            </div>
          </div>

          <div className="absolute bottom-4 right-4 z-30 flex flex-col items-end gap-2">
            {showHelp && (
              <div className="w-56 rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-3 text-[12px] leading-relaxed text-[var(--color-text-muted)] shadow-[var(--elevation-floating)]">
                <div className="mb-1.5 font-medium text-[var(--color-text-base)]">画布操作</div>
                <ul className="space-y-1 text-[var(--color-text-faint)]">
                  <li>滚轮 / 双指滑动：平移</li>
                  <li>⌘/Ctrl + 滚轮 / 双指捏合：缩放</li>
                  <li>拖拽空白处：平移</li>
                  <li>点击卡片：全屏预览</li>
                </ul>
              </div>
            )}
            <div className="flex items-center overflow-hidden rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)]" role="group" aria-label="画布缩放控制">
              <button onClick={panZoom.zoomOut} title="缩小" aria-label="缩小画布" className="flex h-9 w-9 items-center justify-center border-r border-[var(--color-border-base)] text-[var(--color-text-faint)] transition-colors hover:bg-[var(--color-bg-deep)]">
                <Minus size={14} aria-hidden="true" />
              </button>
              <button onClick={() => panZoom.zoomTo(1)} title="回到 100%" aria-label="缩放回到 100%" className="h-9 border-r border-[var(--color-border-base)] px-3 text-[12px] font-medium tabular-nums text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-deep)]">
                {Math.round(panZoom.viewport.zoom * 100)}%
              </button>
              <button onClick={panZoom.zoomIn} title="放大" aria-label="放大画布" className="flex h-9 w-9 items-center justify-center border-r border-[var(--color-border-base)] text-[var(--color-text-faint)] transition-colors hover:bg-[var(--color-bg-deep)]">
                <Plus size={14} aria-hidden="true" />
              </button>
              <button onClick={() => panZoom.fitTo(contentSize.width, contentSize.height)} title="适配屏幕" aria-label="适配屏幕" className="flex h-9 w-9 items-center justify-center border-r border-[var(--color-border-base)] text-[var(--color-text-faint)] transition-colors hover:bg-[var(--color-bg-deep)]">
                <Maximize2 size={14} aria-hidden="true" />
              </button>
              <button onClick={() => setShowHelp(v => !v)} title="操作说明" aria-label="操作说明" aria-expanded={showHelp} className={`flex h-9 w-9 items-center justify-center transition-colors hover:bg-[var(--color-bg-deep)] ${showHelp ? 'text-[var(--color-text-accent)]' : 'text-[var(--color-text-faint)]'}`}>
                <HelpCircle size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function PageGridRow({ pages, reloadKey, onOpenPage, sessionId, onAddToConversation }: {
  pages: CanvasPage[]
  reloadKey: number
  onOpenPage: (pageId: string) => void
  sessionId?: string
  onAddToConversation?: (page: CanvasPage) => void
}) {
  const cols = computeGridColumns(pages.length)
  const rows: CanvasPage[][] = []
  for (let i = 0; i < pages.length; i += cols) {
    rows.push(pages.slice(i, i + cols))
  }
  // 用首卡尺寸做占位对齐
  const pad = cardAspectFor(pages[0]?.deviceType)

  return (
    <>
      {rows.map((row, rowIdx) => (
        <div key={rowIdx} className="flex" style={{ gap: CARD_GAP_X }}>
          {row.map((page) => (
            <CanvasPageCard
              key={page.pageId}
              page={page}
              reloadKey={reloadKey}
              onOpen={onOpenPage}
              sessionId={sessionId}
              onAddToConversation={onAddToConversation}
            />
          ))}
          {row.length < cols && Array.from({ length: cols - row.length }).map((_, i) => (
            <div key={`pad-${i}`} style={{ width: pad.w, height: pad.h }} />
          ))}
        </div>
      ))}
    </>
  )
}

function computeGridColumns(pageCount: number): number {
  if (pageCount === 1) return 1
  if (pageCount <= 4) return 2
  return 3
}

// ============================================================================
// 画布卡片
// ============================================================================

const CanvasPageCard = memo(function CanvasPageCard({ page, reloadKey, onOpen, sessionId, onAddToConversation }: {
  page: CanvasPage
  reloadKey: number
  onOpen: (pageId: string) => void
  sessionId?: string
  onAddToConversation?: (page: CanvasPage) => void
}) {
  const clickable = page.status === 'done' && !!page.html && !isEmptyHtml(page.html)
  const canAttach = page.status === 'done' && !!page.path && !!onAddToConversation
  const card = cardAspectFor(page.deviceType)
  const previewDevice = toPreviewDevice(page.deviceType)
  const deviceSize = DEVICE_SIZES[previewDevice]
  const scale = card.w / deviceSize.w
  const thumbHeight = Math.round(card.h / scale)

  // srcdoc 预处理（base 注入 + 相对 URL 重写）开销与 HTML 大小成正比，避免每次渲染重算
  const srcDoc = useMemo(
    () => (page.html ? injectPreviewBase(page.html, sessionId, page.path) : ''),
    [page.html, sessionId, page.path],
  )

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen(page.pageId)
    }
  }

  function handleAdd(e: React.MouseEvent) {
    e.stopPropagation()
    e.preventDefault()
    if (!page.path || !onAddToConversation) return
    onAddToConversation(page)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 px-1 text-xs text-[var(--color-text-faint)]" style={{ width: card.w }}>
        <FileCode size={12} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate" title={page.title}>{page.title}</span>
        {canAttach ? (
          <button
            type="button"
            onClick={handleAdd}
            className="ml-auto flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[10px] text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-layer-1)] hover:text-[var(--color-text-accent)]"
            title="添加到对话"
            aria-label={`将 ${page.title} 添加到对话`}
          >
            <MessageSquarePlus size={12} aria-hidden="true" />
            添加到对话
          </button>
        ) : page.status === 'generating' ? (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px] text-[var(--color-text-accent)]">
            <Loader2 size={10} className="animate-spin" aria-hidden="true" />
            生成中
          </span>
        ) : page.status === 'error' ? (
          <span className="ml-auto shrink-0 text-[10px] text-[var(--color-state-danger-fg)]">失败</span>
        ) : null}
      </div>

      <div
        role={clickable ? 'button' : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-label={clickable ? `全屏预览 ${page.title}` : undefined}
        title={page.description || (clickable ? '点击全屏预览' : undefined)}
        onClick={clickable ? () => onOpen(page.pageId) : undefined}
        onKeyDown={clickable ? handleKeyDown : undefined}
        className={[
          'group relative bg-[var(--color-bg-base)] border rounded-lg shadow-[var(--elevation-raised)] transition-[border-color,box-shadow] duration-200',
          clickable
            ? 'cursor-pointer border-[var(--color-border-base)] hover:border-[var(--color-text-accent)]/40 hover:shadow-[var(--elevation-floating)]'
            : 'border-[var(--color-border-base)]',
        ].join(' ')}
        style={{ width: card.w, height: card.h }}
      >
        {page.status === 'generating' ? (
          <GeneratingSkeleton />
        ) : page.status === 'error' ? (
          <ErrorSkeleton error={page.error} />
        ) : page.html && !isEmptyHtml(page.html) ? (
          <div className="absolute inset-0 overflow-hidden rounded-lg">
            <iframe
              key={`${page.pageId}-${reloadKey}`}
              srcDoc={srcDoc}
              className="pointer-events-none"
              loading="lazy"
              style={{
                width: `${deviceSize.w}px`,
                height: `${thumbHeight}px`,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
                border: '0',
              }}
              sandbox="allow-scripts"
              title={page.title}
            />
          </div>
        ) : page.status === 'done' ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center">
            <span className="text-[12px] font-medium text-[var(--color-text-muted)]">页面内容为空</span>
            <span className="text-[11px] text-[var(--color-text-faint)]">生成可能未完成，可追加指令重试</span>
          </div>
        ) : null}

        {clickable && (
          <>
            <div className="pointer-events-none absolute inset-0 rounded-lg bg-black/0 transition-colors group-hover:bg-black/8" aria-hidden="true" />
            <div
              className="pointer-events-none absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 translate-y-1 items-center gap-1.5 rounded-[var(--radius-lg)] bg-[var(--color-bg-base)]/95 px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-muted)] opacity-0 shadow-[var(--elevation-raised)] backdrop-blur-sm transition-all duration-150 group-hover:translate-y-0 group-hover:opacity-100"
              aria-hidden="true"
            >
              <Maximize2 size={11} />
              点击预览
            </div>
          </>
        )}
      </div>
    </div>
  )
})

function GeneratingSkeleton() {
  return (
    <div className="absolute inset-0 overflow-hidden rounded-lg bg-[var(--color-bg-layer-1)]" role="status" aria-live="polite" aria-label="页面生成中">
      <div className="absolute top-3 left-3 right-3 h-2 rounded bg-[var(--color-bg-layer-3)] animate-pulse" aria-hidden="true" />
      <div className="absolute top-8 left-3 right-3 h-12 rounded bg-[var(--color-bg-layer-3)] animate-pulse" aria-hidden="true" />
      <div className="absolute top-24 left-3 right-3 h-3 rounded bg-[var(--color-bg-layer-3)] animate-pulse" aria-hidden="true" />
      <div className="absolute left-3 right-3 h-3 rounded bg-[var(--color-bg-layer-3)] animate-pulse" style={{ top: '120px' }} aria-hidden="true" />
    </div>
  )
}

function ErrorSkeleton({ error }: { error?: string }) {
  function handleRetry() {
    const input = document.getElementById('message-input') as HTMLTextAreaElement | null
    if (input) {
      input.focus()
      if (!input.value.trim()) {
        input.value = '请重新生成失败的页面'
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
  }
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center overflow-hidden rounded-lg bg-[var(--color-state-danger-bg)] px-4" role="alert">
      <AlertCircle size={22} className="text-[var(--color-state-danger-fg)]" aria-hidden="true" />
      <div className="mt-2 text-[12px] font-medium text-[var(--color-state-danger-fg)]">生成失败</div>
      {error ? (
        <div className="mt-1 line-clamp-2 max-w-full text-center text-[11px] leading-relaxed text-[var(--color-state-danger-fg)]/70" title={error}>
          {error}
        </div>
      ) : (
        <div className="mt-1 text-center text-[11px] leading-relaxed text-[var(--color-state-danger-fg)]/70">
          可在左侧对话中让 Agent 重新生成此页
        </div>
      )}
      <button
        onClick={handleRetry}
        className="mt-3 flex items-center gap-1 rounded-md border border-[var(--color-state-danger-fg)]/30 bg-[var(--color-bg-base)]/80 px-2.5 py-1 text-[11px] font-medium text-[var(--color-state-danger-fg)] transition-colors hover:bg-[var(--color-bg-base)]"
      >
        <RefreshCw size={11} aria-hidden="true" />
        去对话重试
      </button>
    </div>
  )
}

// ============================================================================
// 全屏预览（点阵画布 + 浮动胶囊工具条 + 四边拖拽调整视口）
// ============================================================================

/**
 * iframe 延迟挂载时长：略大于 fs-in 入场动画（160ms）。
 * 点击后先渲染轻量外壳 + 骨架让动画流畅播完，再承担 srcdoc 解析/脚本执行的主线程成本。
 */
const IFRAME_MOUNT_DELAY_MS = 200

function FullscreenPreview({
  page, pageIndex, pageCount, onPrev, onNext,
  reloadKey, onReload, onClose, sessionId,
}: {
  page: CanvasPage
  pageIndex: number
  pageCount: number
  onPrev: () => void
  onNext: () => void
  reloadKey: number
  onReload: () => void
  onClose: () => void
  sessionId?: string
}) {
  const [showCode, setShowCode] = useState(false)
  const [showCustom, setShowCustom] = useState(false)
  const [customW, setCustomW] = useState('390')
  const [customH, setCustomH] = useState('844')
  const [viewport, setViewport] = useState<PreviewViewport>(() => ({
    kind: 'preset',
    device: toPreviewDevice(page.deviceType),
  }))

  // 翻页时重置为该页优先端
  useEffect(() => {
    setViewport({ kind: 'preset', device: toPreviewDevice(page.deviceType) })
    setShowCustom(false)
  }, [page.pageId, page.deviceType])

  const html = page.html || ''
  const size = resolvePreviewSize(viewport)
  const fit = useFitToWidth(size)
  const kind = frameKindFor(viewport, page.deviceType)
  const canNavigate = pageIndex >= 0 && pageCount > 1
  const sizeLabel = `${size.w} × ${size.h}`

  // srcdoc 预处理开销与 HTML 大小成正比；仅在页面/会话/路径变化时重算
  const srcDoc = useMemo(
    () => injectPreviewBase(html, sessionId, page.path),
    [html, sessionId, page.path],
  )

  // 延迟挂载 iframe + 加载态：翻页/刷新时重置，避免白框干等
  const [iframeMounted, setIframeMounted] = useState(false)
  const [iframeLoaded, setIframeLoaded] = useState(false)
  useEffect(() => {
    setIframeMounted(false)
    setIframeLoaded(false)
    const timer = window.setTimeout(() => setIframeMounted(true), IFRAME_MOUNT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [page.pageId, reloadKey])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'ArrowLeft') onPrev()
      if (e.key === 'ArrowRight') onNext()
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [onClose, onPrev, onNext])

  function openCustom() {
    if (!showCustom) {
      setCustomW(String(size.w))
      setCustomH(String(size.h))
    }
    setShowCustom(v => !v)
  }

  function applyCustom() {
    const w = Number(customW)
    const h = Number(customH)
    if (!Number.isFinite(w) || !Number.isFinite(h)) return
    setViewport({ kind: 'custom', w, h })
    setShowCustom(false)
  }

  /** 四边拖拽：冻结自适应缩放（拖拽所见即所得），并切换为自定义视口 */
  function handleResizeStart() {
    fit.disableFit()
    if (viewport.kind !== 'custom') {
      setViewport({ kind: 'custom', w: size.w, h: size.h })
    }
  }

  function handleResize(next: { w: number; h: number }) {
    setViewport({ kind: 'custom', w: next.w, h: next.h })
  }

  const activeDesktop = viewport.kind === 'preset' && viewport.device === 'desktop'
  const activeMobile = viewport.kind === 'preset' && viewport.device === 'mobile'
  const activeTablet = viewport.kind === 'preset' && viewport.device === 'tablet'
  const activeCustom = viewport.kind === 'custom'

  const pill = 'flex h-9 items-center gap-1 rounded-[var(--radius-xl)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)]/95 px-1.5 shadow-[var(--elevation-raised)] backdrop-blur-sm'

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col canvas-grid animate-fs-in"
      role="dialog"
      aria-modal="true"
      aria-label={`全屏预览: ${page.title}`}
    >
      {/* ===== 顶部胶囊工具区（浮动于点阵画布之上） ===== */}
      <div className="relative z-50 flex shrink-0 items-start justify-between gap-3 p-3">
        {/* 左：标题 + 翻页 */}
        <div className={`${pill} max-w-[32vw]`}>
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
            <FileCode size={13} aria-hidden="true" />
          </div>
          <span className="truncate pl-0.5 pr-1 text-[13px] font-medium text-[var(--color-text-base)]" title={page.description || page.title}>
            {page.title}
          </span>
          {canNavigate && (
            <div className="flex shrink-0 items-center gap-0.5 border-l border-[var(--color-border-muted)] pl-1.5">
              <button onClick={onPrev} disabled={pageIndex <= 0} className={`${tbBtnClass(false)} disabled:opacity-30`} title="上一页 (←)" aria-label="上一页">
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="min-w-[3rem] text-center text-[11px] tabular-nums text-[var(--color-text-faint)]">{pageIndex + 1} / {pageCount}</span>
              <button onClick={onNext} disabled={pageIndex >= pageCount - 1} className={`${tbBtnClass(false)} disabled:opacity-30`} title="下一页 (→)" aria-label="下一页">
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* 中：设备切换 + 自定义尺寸（绝对居中，窄屏隐藏） */}
        {!showCode && (
          <div className={`${pill} absolute left-1/2 top-3 hidden -translate-x-1/2 min-[720px]:flex`}>
            <DeviceButton active={activeDesktop} onClick={() => setViewport({ kind: 'preset', device: 'desktop' })} title="桌面端">
              <Monitor size={14} aria-hidden="true" />
            </DeviceButton>
            <DeviceButton active={activeMobile} onClick={() => setViewport({ kind: 'preset', device: 'mobile' })} title="移动端">
              <Smartphone size={14} aria-hidden="true" />
            </DeviceButton>
            <DeviceButton active={activeTablet} onClick={() => setViewport({ kind: 'preset', device: 'tablet' })} title="平板">
              <Tablet size={14} aria-hidden="true" />
            </DeviceButton>
            <TbDivider dark={false} />
            <div className="relative">
              <button
                onClick={openCustom}
                className={`rounded-[var(--radius-lg)] px-2 py-1 text-[12px] transition-colors ${
                  activeCustom || showCustom
                    ? 'bg-[var(--alpha-dark-8)] text-[var(--color-text-base)]'
                    : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
                }`}
                aria-expanded={showCustom}
              >
                自定义
              </button>
              {showCustom && (
                <>
                  <div className="fixed inset-0 z-[60]" onClick={() => setShowCustom(false)} aria-hidden="true" />
                  <div className="absolute left-1/2 top-11 z-[70] w-60 -translate-x-1/2 rounded-[var(--radius-xl)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-3.5 shadow-[var(--elevation-floating)]">
                    <div className="mb-2 text-[11px] font-medium text-[var(--color-text-faint)]">视口尺寸（px）</div>
                    <div className="flex items-center gap-2">
                      <input
                        value={customW}
                        onChange={e => setCustomW(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        inputMode="numeric"
                        className="w-full min-w-0 rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-deep)] px-2.5 py-1.5 text-[12px] tabular-nums text-[var(--color-text-base)] outline-none focus:border-[var(--color-border-focus)]"
                        aria-label="宽度"
                      />
                      <span className="text-[var(--color-text-faint)]">×</span>
                      <input
                        value={customH}
                        onChange={e => setCustomH(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        inputMode="numeric"
                        className="w-full min-w-0 rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-deep)] px-2.5 py-1.5 text-[12px] tabular-nums text-[var(--color-text-base)] outline-none focus:border-[var(--color-border-focus)]"
                        aria-label="高度"
                      />
                    </div>
                    <button
                      onClick={applyCustom}
                      className="mt-2.5 w-full rounded-lg bg-[var(--color-bg-contrast)] py-1.5 text-[12px] font-medium text-[var(--color-text-contrast)] shadow-[var(--elevation-button-contrast)] transition-[background,box-shadow] duration-200 ease-out hover:shadow-[var(--elevation-button-contrast-hover)]"
                    >
                      应用
                    </button>
                    <div className="mt-2 text-center text-[10px] leading-relaxed text-[var(--color-text-faint)]">
                      也可以直接拖拽预览框的四边调整尺寸
                    </div>
                  </div>
                </>
              )}
            </div>
            <span className="min-w-[4.5rem] text-center text-[11px] tabular-nums text-[var(--color-text-faint)]">{sizeLabel}</span>
          </div>
        )}

        {/* 右：缩放 / 源码 / 导出 / 关闭 */}
        <div className={`${pill} ml-auto`}>
          <PreviewToolbarActions
            dark={false}
            html={html}
            filename={page.path || page.title}
            showCode={showCode}
            onToggleCode={() => setShowCode(v => !v)}
            fit={fit}
            onReload={onReload}
          />
          <TbDivider dark={false} />
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-lg)] text-[var(--color-text-faint)] transition-colors hover:bg-[var(--alpha-dark-6)] hover:text-[var(--color-text-base)]"
            title="关闭 (Esc)"
            aria-label="关闭全屏预览"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ===== 内容区 ===== */}
      {showCode ? (
        <CodeView html={html} />
      ) : (
        <div ref={fit.containerRef} className="relative z-0 flex flex-1 overflow-auto px-8 pb-8">
          <div className="m-auto origin-center transition-transform" style={{ transform: `scale(${fit.zoom})` }}>
            <FrameResizer size={size} zoom={fit.zoom} onResizeStart={handleResizeStart} onResize={handleResize}>
              <DeviceFrame kind={kind} title={page.title}>
                <div className="relative" style={{ width: size.w, height: size.h }}>
                  {iframeMounted ? (
                    <iframe
                      key={`${reloadKey}-${page.pageId}`}
                      srcDoc={srcDoc}
                      onLoad={() => setIframeLoaded(true)}
                      style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
                      sandbox="allow-scripts allow-forms allow-popups"
                      title={page.title}
                    />
                  ) : null}
                  {!iframeLoaded ? (
                    <div
                      className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--color-bg-base)]"
                      role="status"
                      aria-live="polite"
                    >
                      <Loader2 size={18} className="animate-spin text-[var(--color-text-faint)]" aria-hidden="true" />
                      <span className="text-[12px] text-[var(--color-text-faint)]">页面加载中…</span>
                    </div>
                  ) : null}
                </div>
              </DeviceFrame>
            </FrameResizer>
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================================
// 预览框四边/四角拖拽调整视口尺寸
// ============================================================================

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const RESIZE_MIN_W = 240
const RESIZE_MIN_H = 240

function cursorForEdge(edge: ResizeEdge): string {
  if (edge === 'e' || edge === 'w') return 'ew-resize'
  if (edge === 'n' || edge === 's') return 'ns-resize'
  if (edge === 'ne' || edge === 'sw') return 'nesw-resize'
  return 'nwse-resize'
}

function FrameResizer({ size, zoom, onResizeStart, onResize, children }: {
  size: { w: number; h: number }
  zoom: number
  onResizeStart: () => void
  onResize: (next: { w: number; h: number }) => void
  children: React.ReactNode
}) {
  const [active, setActive] = useState<ResizeEdge | null>(null)
  const dragRef = useRef<{ edge: ResizeEdge; x: number; y: number; w: number; h: number } | null>(null)

  function start(edge: ResizeEdge) {
    return (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      onResizeStart()
      dragRef.current = { edge, x: e.clientX, y: e.clientY, w: size.w, h: size.h }
      setActive(edge)
      e.currentTarget.setPointerCapture(e.pointerId)
    }
  }

  function move(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current
    if (!d) return
    // 指针位移需除以当前缩放比，换算回逻辑像素
    const z = zoom > 0 ? zoom : 1
    const dx = (e.clientX - d.x) / z
    const dy = (e.clientY - d.y) / z
    let w = d.w
    let h = d.h
    if (d.edge.includes('e')) w = d.w + dx
    if (d.edge.includes('w')) w = d.w - dx
    if (d.edge.includes('s')) h = d.h + dy
    if (d.edge.includes('n')) h = d.h - dy
    onResize({
      w: Math.round(Math.max(RESIZE_MIN_W, Math.min(3840, w))),
      h: Math.round(Math.max(RESIZE_MIN_H, Math.min(2160, h))),
    })
  }

  function end(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return
    dragRef.current = null
    setActive(null)
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch {}
  }

  const handles: Array<{ edge: ResizeEdge; className: string }> = [
    { edge: 'e', className: '-right-1.5 top-4 bottom-4 w-3 cursor-ew-resize' },
    { edge: 'w', className: '-left-1.5 top-4 bottom-4 w-3 cursor-ew-resize' },
    { edge: 's', className: '-bottom-1.5 left-4 right-4 h-3 cursor-ns-resize' },
    { edge: 'n', className: '-top-1.5 left-4 right-4 h-3 cursor-ns-resize' },
    { edge: 'se', className: '-bottom-1.5 -right-1.5 h-4 w-4 cursor-nwse-resize' },
    { edge: 'nw', className: '-top-1.5 -left-1.5 h-4 w-4 cursor-nwse-resize' },
    { edge: 'ne', className: '-top-1.5 -right-1.5 h-4 w-4 cursor-nesw-resize' },
    { edge: 'sw', className: '-bottom-1.5 -left-1.5 h-4 w-4 cursor-nesw-resize' },
  ]

  return (
    <div className="group/frame relative">
      {children}
      {/* 命中区（四边 + 四角） */}
      {handles.map(({ edge, className }) => (
        <div
          key={edge}
          className={`absolute z-20 touch-none ${className}`}
          style={{ cursor: cursorForEdge(edge) }}
          onPointerDown={start(edge)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          role="separator"
          aria-orientation={edge === 'e' || edge === 'w' ? 'vertical' : 'horizontal'}
          aria-label="拖拽调整预览尺寸"
        />
      ))}
      {/* 视觉手柄：四边中点短棒，常显提示可拖拽 */}
      {(['e', 'w', 's', 'n'] as const).map((side) => {
        const highlighted = active?.includes(side)
        return (
          <div
            key={side}
            aria-hidden="true"
            className={`pointer-events-none absolute z-10 rounded-full transition-[background-color,opacity] ${
              side === 'e' ? '-right-[3px] top-1/2 h-9 w-1.5 -translate-y-1/2'
              : side === 'w' ? '-left-[3px] top-1/2 h-9 w-1.5 -translate-y-1/2'
              : side === 's' ? '-bottom-[3px] left-1/2 h-1.5 w-9 -translate-x-1/2'
              : '-top-[3px] left-1/2 h-1.5 w-9 -translate-x-1/2'
            } ${highlighted ? 'bg-[var(--color-bg-contrast)] opacity-100' : 'bg-[var(--color-text-faint)] opacity-40 group-hover/frame:opacity-70'}`}
          />
        )
      })}
      {/* 拖拽期间覆盖层：屏蔽 iframe 指针事件并保持光标一致 */}
      {active && <div className="fixed inset-0 z-[90]" style={{ cursor: cursorForEdge(active) }} aria-hidden="true" />}
    </div>
  )
}

// ============================================================================
// 单页预览
// ============================================================================

function SinglePreview({
  html, pagePath, deviceType, showCode, onToggleCode, reloadKey, onReload, sessionId,
}: {
  html: string
  pagePath?: string
  deviceType?: DesignDeviceType
  showCode: boolean
  onToggleCode: () => void
  reloadKey: number
  onReload: () => void
  sessionId?: string
}) {
  const [viewport, setViewport] = useState<PreviewViewport>({
    kind: 'preset',
    device: toPreviewDevice(deviceType),
  })
  const size = resolvePreviewSize(viewport)
  const fit = useFitToWidth(size)
  const kind = frameKindFor(viewport, deviceType)
  const srcDoc = useMemo(
    () => injectPreviewBase(html, sessionId, pagePath),
    [html, sessionId, pagePath],
  )

  useEffect(() => {
    setViewport({ kind: 'preset', device: toPreviewDevice(deviceType) })
  }, [deviceType])

  return (
    <div className="flex flex-1 flex-col bg-[#0a0a0a]">
      <div className="relative z-20 flex h-12 items-center justify-between border-b border-white/10 bg-[#111] px-3 text-white">
        <div className="flex items-center gap-2">
          <DeviceButton dark active={viewport.kind === 'preset' && viewport.device === 'desktop'} onClick={() => setViewport({ kind: 'preset', device: 'desktop' })} title="桌面端">
            <Monitor size={13} aria-hidden="true" />
          </DeviceButton>
          <DeviceButton dark active={viewport.kind === 'preset' && viewport.device === 'mobile'} onClick={() => setViewport({ kind: 'preset', device: 'mobile' })} title="移动端">
            <Smartphone size={13} aria-hidden="true" />
          </DeviceButton>
          <DeviceButton dark active={viewport.kind === 'preset' && viewport.device === 'tablet'} onClick={() => setViewport({ kind: 'preset', device: 'tablet' })} title="平板">
            <Tablet size={13} aria-hidden="true" />
          </DeviceButton>
          <span className="ml-2 text-xs tabular-nums text-white/40">{size.w} × {size.h}</span>
        </div>
        <div className="flex items-center gap-1">
          <PreviewToolbarActions
            dark
            html={html}
            filename="preview.html"
            showCode={showCode}
            onToggleCode={onToggleCode}
            fit={fit}
            onReload={onReload}
          />
        </div>
      </div>

      {showCode ? (
        <CodeView html={html} />
      ) : (
        <div ref={fit.containerRef} className="flex flex-1 items-center justify-center overflow-auto p-6">
          <div className="origin-center transition-transform" style={{ transform: `scale(${fit.zoom})` }}>
            <DeviceFrame kind={kind} title="Preview" sizeLabel={`${size.w} × ${size.h}`}>
              <iframe
                key={reloadKey}
                srcDoc={srcDoc}
                style={{ width: size.w, height: size.h, border: 0, display: 'block' }}
                sandbox="allow-scripts allow-forms allow-popups"
                title="preview"
              />
            </DeviceFrame>
          </div>
        </div>
      )}
    </div>
  )
}

function PreviewToolbarActions({
  dark, html, filename, showCode, onToggleCode, fit, onReload,
}: {
  dark: boolean
  html: string
  filename: string
  showCode: boolean
  onToggleCode: () => void
  fit: ReturnType<typeof useFitToWidth>
  onReload: () => void
}) {
  const [copied, setCopied] = useState(false)
  const iconSize = dark ? 14 : 13
  const textMuted = dark ? 'text-white/50' : 'text-[var(--color-text-faint)]'

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(html)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* ignore */ }
  }

  return (
    <>
      {!showCode && (
        <>
          <button onClick={fit.zoomOut} className={tbBtnClass(dark)} title="缩小" aria-label="缩小">
            <ZoomOut size={iconSize} aria-hidden="true" />
          </button>
          <span className={`w-10 text-center text-xs tabular-nums ${textMuted}`} aria-hidden="true">
            {Math.round(fit.zoom * 100)}%
          </span>
          <button onClick={fit.zoomIn} className={tbBtnClass(dark)} title="放大" aria-label="放大">
            <ZoomIn size={iconSize} aria-hidden="true" />
          </button>
          <button
            onClick={fit.fitToScreen}
            className={tbBtnClass(dark, fit.fitToWidth)}
            title="适应宽度"
            aria-label="适应宽度"
            aria-pressed={fit.fitToWidth}
          >
            <Maximize2 size={iconSize} aria-hidden="true" />
          </button>
          <TbDivider dark={dark} />
        </>
      )}
      <button
        onClick={onToggleCode}
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[13px] transition-colors ${
          showCode
            ? (dark ? 'bg-white/12 text-white' : 'bg-[var(--alpha-dark-8)] text-[var(--color-text-base)]')
            : (dark ? 'text-white/55 hover:bg-white/8 hover:text-white' : 'text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]')
        }`}
        title={showCode ? '查看预览' : '查看源码'}
        aria-pressed={showCode}
      >
        {showCode ? <Eye size={iconSize} aria-hidden="true" /> : <Code2 size={iconSize} aria-hidden="true" />}
        {showCode ? '预览' : '源码'}
      </button>
      {showCode && (
        <button onClick={handleCopy} className={tbBtnClass(dark)} title="复制源码" aria-label="复制源码">
          {copied
            ? <Check size={iconSize} className={dark ? 'text-[var(--color-state-success-fg)]' : 'text-[var(--color-text-accent)]'} aria-hidden="true" />
            : <Copy size={iconSize} aria-hidden="true" />}
        </button>
      )}
      <button onClick={onReload} className={tbBtnClass(dark)} title="刷新" aria-label="刷新预览">
        <RefreshCw size={iconSize} aria-hidden="true" />
      </button>
      <button onClick={() => downloadHtml(html, filename)} className={tbBtnClass(dark)} title="下载 HTML" aria-label="下载 HTML 文件">
        <Download size={iconSize} aria-hidden="true" />
      </button>
      <button onClick={() => openHtmlInNewTab(html)} className={tbBtnClass(dark)} title="新窗口打开" aria-label="在新窗口打开">
        <ExternalLink size={iconSize} aria-hidden="true" />
      </button>
    </>
  )
}

function EmptyState({ isRunning }: { isRunning?: boolean }) {
  return (
    <div className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-[var(--color-bg-deep)] canvas-grid px-6">
      {/* 静物舞台：暗示「页面将落在这里」 */}
      <div
        className="pointer-events-none mb-8 w-[min(280px,70vw)] rounded-[var(--radius-xl)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)]"
        aria-hidden="true"
      >
        <div className="flex h-8 items-center gap-1.5 border-b border-[var(--color-border-muted)] px-3">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-bg-layer-3)]" />
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-bg-layer-3)]" />
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-bg-layer-3)]" />
        </div>
        <div className="space-y-2.5 p-4">
          <div className="h-2.5 w-2/5 rounded-sm bg-[var(--color-bg-layer-2)]" />
          <div className="h-2 w-full rounded-sm bg-[var(--color-bg-layer-2)]" />
          <div className="h-2 w-4/5 rounded-sm bg-[var(--color-bg-layer-2)]" />
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="aspect-[4/3] rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)]" />
            <div className="aspect-[4/3] rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)]" />
            <div className="aspect-[4/3] rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)]" />
          </div>
        </div>
      </div>

      {isRunning ? (
        <>
          <div className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.02em] text-[var(--color-text-base)]">
            <Loader2 size={16} className="animate-spin text-[var(--color-text-muted)]" aria-hidden="true" />
            正在生成页面
          </div>
          <div className="mt-2 max-w-[280px] text-center text-[13px] leading-relaxed text-[var(--color-text-faint)]">
            完成后将自动显示在画布上
          </div>
        </>
      ) : (
        <>
          <div className="text-[15px] font-medium tracking-[-0.02em] text-[var(--color-text-base)]">
            画布预览
          </div>
          <div className="mt-2 max-w-[280px] text-center text-[13px] leading-relaxed text-[var(--color-text-faint)]">
            在对话区描述设计需求，生成的页面将实时显示在这里
          </div>
        </>
      )}
    </div>
  )
}

function CodeView({ html }: { html: string }) {
  const highlighted = useMemo(() => highlightHtml(html), [html])
  const lineCount = useMemo(() => html.split('\n').length, [html])
  const lineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'),
    [lineCount],
  )
  return (
    <div className="flex-1 overflow-auto bg-[var(--color-grey-1200)]" role="region" aria-label="HTML 源代码视图">
      <div className="flex min-h-full font-mono text-[13px] leading-relaxed">
        <pre className="sticky left-0 select-none border-r border-[var(--color-border-base)] bg-[var(--color-grey-1200)] px-3 py-4 text-right text-[#6a9955]/60" aria-hidden="true">
          {lineNumbers}
        </pre>
        <pre className="px-4 py-4 text-[#d4d4d4]">
          <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      </div>
    </div>
  )
}

function DeviceButton({ active, onClick, title, children, dark = false }: {
  active: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
  dark?: boolean
}) {
  const cls = dark
    ? (active ? 'bg-white/12 text-white' : 'text-white/55 hover:bg-white/8 hover:text-white')
    : (active ? 'bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)]' : 'text-[var(--color-text-faint)] hover:bg-[var(--color-bg-deep)] hover:text-[var(--color-text-base)]')
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={`rounded-md p-1.5 transition-colors ${cls}`}
    >
      {children}
    </button>
  )
}
