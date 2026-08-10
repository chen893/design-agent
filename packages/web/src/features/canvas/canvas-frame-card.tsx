import { memo, type MouseEvent, type PointerEvent } from 'react'
import { AlertCircle, FileCode, Loader2, Maximize2 } from 'lucide-react'
import type { CanvasFrame } from '../../types.js'
import { DEVICE_SIZES, toPreviewDevice } from '../../device.js'

export const CanvasFrameCard = memo(function CanvasFrameCard({
  frame,
  versionLabel,
  selected,
  reloadKey,
  position,
  onPointerDown,
  onSelect,
  onOpen,
  onContextMenu,
}: {
  frame: CanvasFrame
  versionLabel: string
  selected: boolean
  reloadKey: number
  position?: { x: number; y: number }
  onPointerDown: (
    kind: 'frame' | 'section',
    id: string,
    event: PointerEvent,
  ) => void
  onSelect: (frameId: string, additive: boolean) => void
  onOpen: (frameId: string) => void
  onContextMenu: (
    kind: 'frame' | 'section',
    id: string,
    event: MouseEvent,
  ) => void
}) {
  const device = toPreviewDevice(frame.deviceType)
  const deviceSize = DEVICE_SIZES[device]
  const scale = frame.width / deviceSize.w
  const previewUrl = frame.status === 'done'
    ? frame.contentUrl
    : frame.status === 'generating'
      ? frame.baseContentUrl
      : undefined
  const clickable = frame.status === 'done'

  return (
    <article
      data-canvas-object="frame"
      className={`group absolute ${selected ? 'z-10' : 'z-0'}`}
      style={{
        left: position?.x ?? frame.x,
        top: position?.y ?? frame.y,
        width: frame.width,
      }}
      onContextMenu={(event) => onContextMenu('frame', frame.frameId, event)}
    >
      <div className="absolute -top-8 left-0 flex h-7 w-full items-center gap-1.5 text-[12px] text-[var(--color-text-muted)]">
        <span className="shrink-0 bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--color-text-faint)]">
          {versionLabel}
        </span>
        <FileCode size={12} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={frame.title}>{frame.title}</span>
        <FrameStatus frame={frame} />
      </div>
      <div
        className={`relative overflow-hidden bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)] transition-shadow ${
          selected
            ? 'cursor-move ring-2 ring-[var(--color-accent)] ring-offset-2 ring-offset-[var(--color-bg-deep)]'
            : 'cursor-default group-hover:shadow-[var(--elevation-overlay)]'
        }`}
        style={{ width: frame.width, height: frame.height }}
      >
        {previewUrl ? (
          <iframe
            key={`${frame.frameId}-${reloadKey}`}
            src={withReload(previewUrl, reloadKey)}
            className="pointer-events-none border-0"
            loading="lazy"
            style={{
              width: deviceSize.w,
              height: Math.ceil(frame.height / scale),
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            sandbox="allow-scripts"
            title={frame.title}
            tabIndex={-1}
          />
        ) : frame.status === 'error' ? (
          <FrameError error={frame.error} />
        ) : frame.status === 'incomplete' ? (
          <FrameIncomplete />
        ) : (
          <FrameGenerating />
        )}
        {frame.status === 'generating' && previewUrl ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[var(--alpha-dark-30)]">
            <span className="flex items-center gap-2 bg-[var(--color-bg-base)] px-3 py-2 text-[11px] font-medium text-[var(--color-text-base)] shadow-[var(--elevation-raised)]">
              <Loader2
                size={12}
                className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none"
                aria-hidden="true"
              />
              生成中…
            </span>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${versionLabel} ${frame.title}${selected ? '，已选择' : ''}`}
        onPointerDown={(event) => onPointerDown('frame', frame.frameId, event)}
        onDoubleClick={(event) => {
          event.stopPropagation()
          if (clickable) onOpen(frame.frameId)
        }}
        onKeyDown={(event) => {
          if (event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            onSelect(frame.frameId, event.shiftKey || event.metaKey || event.ctrlKey)
          } else if (event.key === 'Enter' && clickable) {
            event.preventDefault()
            event.stopPropagation()
            onOpen(frame.frameId)
          }
        }}
        className="absolute inset-0 z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
      />
      {clickable ? (
        <button
          type="button"
          title="打开交互预览"
          aria-label={`打开 ${frame.title} 的交互预览`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onOpen(frame.frameId)
          }}
          className={`absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center bg-[var(--color-bg-base)] text-[var(--color-text-muted)] shadow-[var(--elevation-raised)] transition-[opacity,color] hover:text-[var(--color-text-base)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
            selected ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
          }`}
        >
          <Maximize2 size={14} aria-hidden="true" />
        </button>
      ) : null}
    </article>
  )
})

function FrameStatus({ frame }: { frame: CanvasFrame }) {
  if (frame.status === 'generating') {
    return (
      <span className="flex items-center gap-1 text-[10px] text-[var(--color-accent-subtle-fg)]">
        <Loader2
          size={10}
          className="animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        生成中
      </span>
    )
  }
  if (frame.status === 'error') {
    return <span className="text-[10px] text-[var(--color-state-danger-fg)]">失败</span>
  }
  if (frame.status === 'incomplete') {
    return <span className="text-[10px] text-[var(--color-text-faint)]">未完成</span>
  }
  return null
}

function FrameGenerating() {
  return (
    <div className="absolute inset-0 animate-pulse bg-[var(--color-bg-layer-1)] motion-reduce:animate-none">
      <div className="m-5 h-4 w-2/5 bg-[var(--color-bg-layer-3)]" />
      <div className="mx-5 mt-4 h-32 bg-[var(--color-bg-layer-2)]" />
      <div className="mx-5 mt-4 h-3 bg-[var(--color-bg-layer-3)]" />
    </div>
  )
}

function FrameError({ error }: { error: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--color-state-danger-bg)] px-8 text-center">
      <AlertCircle
        size={24}
        className="text-[var(--color-state-danger-fg)]"
        aria-hidden="true"
      />
      <span className="mt-2 text-[12px] font-medium text-[var(--color-state-danger-fg)]">
        生成失败
      </span>
      <span className="mt-1 line-clamp-3 text-[11px] text-[var(--color-state-danger-fg)]/70">
        {error}
      </span>
    </div>
  )
}

function FrameIncomplete() {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--color-bg-layer-1)]">
      <FileCode size={24} className="text-[var(--color-text-faint)]" aria-hidden="true" />
      <span className="mt-2 text-[12px] text-[var(--color-text-muted)]">设计稿未完成</span>
    </div>
  )
}

function withReload(contentUrl: string, reloadKey: number): string {
  if (!reloadKey || contentUrl.startsWith('data:')) return contentUrl
  return `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}reload=${reloadKey}`
}
