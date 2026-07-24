/**
 * 设备外框：手机 / 电脑窗口 / 平板 / 纯屏幕板
 * sizeLabel 可选 —— 全屏预览改由工具条展示尺寸时不传，避免与边缘拖拽手柄冲突
 *
 * 手机：顶部系统状态栏占位（含灵动岛），页面内容从状态栏下方开始，避免摄像头遮挡。
 */
import type { ReactNode } from 'react'

/** 状态栏高度：容纳灵动岛并留出上下内边距 */
const PHONE_STATUS_BAR_H = 44

export function DeviceFrame({
  kind,
  title,
  sizeLabel,
  children,
}: {
  kind: 'phone' | 'laptop' | 'tablet' | 'plain'
  title?: string
  sizeLabel?: string
  children: ReactNode
}) {
  const sizeHint = sizeLabel
    ? <span className="text-[11px] tabular-nums text-[var(--color-text-faint)]">{sizeLabel}</span>
    : null

  if (kind === 'phone') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="relative rounded-[28px] bg-[var(--color-grey-1100)] p-[8px] shadow-[var(--elevation-overlay)] ring-1 ring-[var(--alpha-light-10)]">
          <div className="flex flex-col overflow-hidden rounded-[22px] bg-[var(--color-bg-base)]">
            {/* 系统状态栏：占位，灵动岛/摄像头落在此区域内，不叠压页面 */}
            <div
              className="relative z-[1] flex shrink-0 items-center justify-center bg-[var(--color-grey-1100)]"
              style={{ height: PHONE_STATUS_BAR_H }}
              aria-hidden="true"
            >
              <div className="h-[18px] w-[72px] rounded-full bg-[var(--color-grey-1200)] ring-1 ring-[var(--alpha-light-8)]" />
            </div>
            <div className="min-h-0 min-w-0 flex-1">
              {children}
            </div>
          </div>
          <div className="pointer-events-none absolute bottom-[10px] left-1/2 z-10 h-[3px] w-[80px] -translate-x-1/2 rounded-full bg-[var(--alpha-light-24)]" aria-hidden="true" />
        </div>
        {sizeHint}
      </div>
    )
  }

  if (kind === 'tablet') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-[20px] bg-[var(--color-grey-1100)] p-[10px] shadow-[var(--elevation-overlay)] ring-1 ring-[var(--alpha-light-10)]">
          <div className="overflow-hidden rounded-[12px] bg-[var(--color-bg-base)]">
            {children}
          </div>
        </div>
        {sizeHint}
      </div>
    )
  }

  if (kind === 'laptop') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="overflow-hidden rounded-[var(--radius-xl)] bg-[var(--color-grey-1100)] shadow-[var(--elevation-overlay)] ring-1 ring-[var(--alpha-light-10)]">
          <div className="flex h-8 items-center gap-1.5 border-b border-[var(--alpha-light-8)] bg-[var(--color-grey-1000)] px-3">
            <span className="h-2 w-2 rounded-full bg-[var(--alpha-light-30)]" aria-hidden="true" />
            <span className="h-2 w-2 rounded-full bg-[var(--alpha-light-30)]" aria-hidden="true" />
            <span className="h-2 w-2 rounded-full bg-[var(--alpha-light-30)]" aria-hidden="true" />
            <span className="ml-2 truncate text-[11px] text-[var(--alpha-light-40)]">{title || 'Preview'}</span>
          </div>
          <div className="bg-[var(--color-bg-base)]">{children}</div>
        </div>
        {sizeHint}
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="overflow-hidden rounded-[var(--radius-lg)] bg-[var(--color-bg-base)] shadow-[var(--elevation-overlay)] ring-1 ring-[var(--color-border-base)]">
        {children}
      </div>
      {sizeHint}
    </div>
  )
}
