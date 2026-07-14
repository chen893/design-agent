import { useState, useMemo, useEffect, useRef, memo } from 'react'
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

interface Props {
  html: string
  canvasPages?: CanvasPage[]
  isRunning?: boolean
  session?: ChatSession | null
  onPreviewChange?: (html: string) => void
  onCloseMobile?: () => void
  onAddToConversation?: (page: CanvasPage) => void
}

function injectBase(html: string, sessionId: string | undefined): string {
  if (!sessionId) return html
  const baseHref = `/api/sessions/${sessionId}/workspace/`
  const baseTag = `<base href="${baseHref}">`
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, m => m + baseTag)
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, m => m + `<head>${baseTag}</head>`)
  }
  return `${baseTag}${html}`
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
          onReload={() => setReloadKey(k => k + 1)}
          onOpenPage={setFullscreenPageId}
          sessionId={session?.id}
          onAddToConversation={onAddToConversation}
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
        deviceType={pages[0]?.deviceType}
        showCode={showCode}
        onToggleCode={() => setShowCode(!showCode)}
        reloadKey={reloadKey}
        onReload={() => setReloadKey(k => k + 1)}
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
          className="absolute right-3 top-3 z-40 flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-sm md:hidden"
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
            className={`flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-sm transition-colors ${showFiles ? 'text-[var(--color-text-accent)]' : 'text-[var(--color-text-faint)] hover:text-[var(--color-text-base)]'}`}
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
              <div className="absolute bottom-12 left-0 z-20 max-h-80 w-64 overflow-y-auto overscroll-contain rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-lg" role="listbox" aria-label="生成文件列表">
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
  pages, reloadKey, onReload, onOpenPage, sessionId, onAddToConversation,
}: {
  pages: CanvasPage[]
  reloadKey: number
  onReload: () => void
  onOpenPage: (pageId: string) => void
  sessionId?: string
  onAddToConversation?: (page: CanvasPage) => void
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
    <div className="flex flex-1 flex-col bg-[var(--color-bg-deep)]">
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
              <div className="w-56 rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-3 text-[12px] leading-relaxed text-[var(--color-text-muted)] shadow-lg">
                <div className="mb-1.5 font-medium text-[var(--color-text-base)]">画布操作</div>
                <ul className="space-y-1 text-[var(--color-text-faint)]">
                  <li>滚轮 / 双指滑动：平移</li>
                  <li>⌘/Ctrl + 滚轮 / 双指捏合：缩放</li>
                  <li>拖拽空白处：平移</li>
                  <li>点击卡片：全屏预览</li>
                </ul>
              </div>
            )}
            <div className="flex items-center overflow-hidden rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-sm" role="group" aria-label="画布缩放控制">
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
          'group relative bg-[var(--color-bg-base)] border rounded-lg shadow-sm transition-[border-color,box-shadow]',
          clickable
            ? 'cursor-pointer border-[var(--color-border-base)] hover:border-[var(--color-text-accent)]/40 hover:shadow-md'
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
              srcDoc={injectBase(page.html, sessionId)}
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
              className="pointer-events-none absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 translate-y-1 items-center gap-1.5 rounded-full bg-[var(--color-bg-base)]/95 px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-muted)] opacity-0 shadow-md backdrop-blur-sm transition-all duration-150 group-hover:translate-y-0 group-hover:opacity-100"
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
    <div className="absolute inset-0 overflow-hidden rounded-lg bg-gradient-to-br from-[var(--color-bg-base)] to-[var(--color-bg-layer-2)]" role="status" aria-live="polite" aria-label="页面生成中">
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
    <div className="absolute inset-0 flex flex-col items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br from-[var(--color-state-danger-bg)] to-[var(--color-state-danger-bg)]/50 px-4" role="alert">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--color-bg-base)] shadow-sm" aria-hidden="true">
        <AlertCircle size={24} className="text-[var(--color-state-danger-fg)]" />
      </div>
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
// 全屏预览（不透明沉浸 + 设备框 + 自定义尺寸）
// ============================================================================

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
  const fit = useFitToWidth(size, html)
  const kind = frameKindFor(viewport, page.deviceType)
  const canNavigate = pageIndex >= 0 && pageCount > 1
  const sizeLabel = `${size.w} × ${size.h}`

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

  function applyCustom() {
    const w = Number(customW)
    const h = Number(customH)
    if (!Number.isFinite(w) || !Number.isFinite(h)) return
    setViewport({ kind: 'custom', w, h })
    setShowCustom(false)
  }

  const activeDesktop = viewport.kind === 'preset' && viewport.device === 'desktop'
  const activeMobile = viewport.kind === 'preset' && viewport.device === 'mobile'
  const activeTablet = viewport.kind === 'preset' && viewport.device === 'tablet'
  const activeCustom = viewport.kind === 'custom'

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-[#0a0a0a] animate-fs-in"
      role="dialog"
      aria-modal="true"
      aria-label={`全屏预览: ${page.title}`}
    >
      <div className="relative z-50 flex h-12 shrink-0 items-center justify-between border-b border-white/10 bg-[#111] px-4 text-white">
        {/* 左：标题 + 翻页 */}
        <div className="flex min-w-0 items-center gap-2">
          <FileCode size={15} className="shrink-0 text-white/50" aria-hidden="true" />
          <span className="truncate text-[14px] font-medium" title={page.description || page.title}>{page.title}</span>
          {canNavigate && (
            <div className="ml-1 flex shrink-0 items-center gap-0.5">
              <button onClick={onPrev} disabled={pageIndex <= 0} className={`${tbBtnClass(true)} disabled:opacity-30`} title="上一页 (←)" aria-label="上一页">
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="text-xs tabular-nums text-white/45">{pageIndex + 1} / {pageCount}</span>
              <button onClick={onNext} disabled={pageIndex >= pageCount - 1} className={`${tbBtnClass(true)} disabled:opacity-30`} title="下一页 (→)" aria-label="下一页">
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* 中：桌面 / 移动 / 平板 + 自定义 */}
        {!showCode && (
          <div className="absolute left-1/2 z-50 flex -translate-x-1/2 items-center gap-1">
            <DeviceButton dark active={activeDesktop} onClick={() => setViewport({ kind: 'preset', device: 'desktop' })} title="桌面端">
              <Monitor size={14} aria-hidden="true" />
            </DeviceButton>
            <DeviceButton dark active={activeMobile} onClick={() => setViewport({ kind: 'preset', device: 'mobile' })} title="移动端">
              <Smartphone size={14} aria-hidden="true" />
            </DeviceButton>
            <DeviceButton dark active={activeTablet} onClick={() => setViewport({ kind: 'preset', device: 'tablet' })} title="平板">
              <Tablet size={14} aria-hidden="true" />
            </DeviceButton>
            <TbDivider dark />
            <div className="relative">
              <button
                onClick={() => setShowCustom(v => !v)}
                className={`rounded-md px-2 py-1 text-[12px] transition-colors ${
                  activeCustom || showCustom ? 'bg-white/12 text-white' : 'text-white/55 hover:bg-white/8 hover:text-white'
                }`}
                aria-expanded={showCustom}
              >
                自定义
              </button>
              {showCustom && (
                <>
                  <div className="fixed inset-0 z-[60]" onClick={() => setShowCustom(false)} aria-hidden="true" />
                  <div className="absolute left-1/2 top-10 z-[70] w-52 -translate-x-1/2 rounded-lg border border-white/10 bg-[#1a1a1a] p-3 shadow-xl">
                    <div className="mb-2 text-[11px] text-white/50">视口尺寸（px）</div>
                    <div className="flex items-center gap-2">
                      <input
                        value={customW}
                        onChange={e => setCustomW(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        className="relative z-[70] w-16 rounded border border-white/15 bg-black/40 px-2 py-1 text-[12px] tabular-nums text-white outline-none focus:border-white/30"
                        aria-label="宽度"
                      />
                      <span className="text-white/35">×</span>
                      <input
                        value={customH}
                        onChange={e => setCustomH(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        className="relative z-[70] w-16 rounded border border-white/15 bg-black/40 px-2 py-1 text-[12px] tabular-nums text-white outline-none focus:border-white/30"
                        aria-label="高度"
                      />
                    </div>
                    <button
                      onClick={applyCustom}
                      className="mt-2 w-full rounded-md bg-white/12 py-1.5 text-[12px] font-medium text-white hover:bg-white/18"
                    >
                      应用
                    </button>
                  </div>
                </>
              )}
            </div>
            <span className="ml-1 text-xs tabular-nums text-white/40">{sizeLabel}</span>
          </div>
        )}

        {/* 右：缩放 / 源码 / 导出 / 关闭 */}
        <div className="relative z-50 flex items-center gap-1">
          <PreviewToolbarActions
            dark
            html={html}
            filename={page.path || page.title}
            showCode={showCode}
            onToggleCode={() => setShowCode(v => !v)}
            fit={fit}
            onReload={onReload}
          />
          <TbDivider dark />
          <button
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-md text-white/55 hover:bg-white/8 hover:text-white"
            title="关闭 (Esc)"
            aria-label="关闭全屏预览"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {showCode ? (
        <CodeView html={html} />
      ) : (
        <div ref={fit.containerRef} className="relative z-0 flex flex-1 items-center justify-center overflow-auto p-8">
          <div className="origin-center transition-transform" style={{ transform: `scale(${fit.zoom})` }}>
            <DeviceFrame kind={kind} title={page.title} sizeLabel={sizeLabel}>
              <iframe
                key={`${reloadKey}-${page.pageId}-${size.w}x${size.h}`}
                srcDoc={injectBase(html, sessionId)}
                style={{ width: size.w, height: size.h, border: 0, display: 'block' }}
                sandbox="allow-scripts allow-forms allow-popups"
                title={page.title}
              />
            </DeviceFrame>
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================================
// 单页预览
// ============================================================================

function SinglePreview({
  html, deviceType, showCode, onToggleCode, reloadKey, onReload, sessionId,
}: {
  html: string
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
  const fit = useFitToWidth(size, html)
  const kind = frameKindFor(viewport, deviceType)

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
                srcDoc={injectBase(html, sessionId)}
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
    <div className="flex flex-1 flex-col items-center justify-center bg-[var(--color-bg-deep)] canvas-grid px-6">
      {isRunning ? (
        <>
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--color-bg-base)] shadow-sm">
            <Loader2 size={28} className="animate-spin text-[var(--color-text-accent)]" aria-hidden="true" />
          </div>
          <div className="text-[15px] font-medium text-[var(--color-text-base)]">正在生成页面</div>
          <div className="mt-1.5 max-w-[280px] text-center text-[13px] leading-relaxed text-[var(--color-text-faint)]">
            Agent 正在编写 HTML/CSS，完成后将自动显示在画布上
          </div>
        </>
      ) : (
        <>
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--color-bg-base)] shadow-sm">
            <Layers size={28} className="text-[var(--color-text-faint)]" aria-hidden="true" />
          </div>
          <div className="text-[15px] font-medium text-[var(--color-text-muted)]">画布预览</div>
          <div className="mt-1.5 max-w-[280px] text-center text-[13px] leading-relaxed text-[var(--color-text-faint)]">
            在对话区描述设计需求，Agent 生成的 HTML 页面将实时显示在这里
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
