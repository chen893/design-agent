/**
 * 设备外框：手机 / 电脑窗口 / 平板 / 纯屏幕板
 *
 * 手机对标 Apple 营销机模：灵动岛落在顶框（硬件区），不叠压屏幕内容；
 * 页面区域全幅显示，无额外状态栏条。
 */
import type { ReactNode } from 'react'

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
        <div className="phone-device" data-device="iphone">
          {/* 灵动岛：仅占顶框硬件区，不进入屏幕 */}
          <div className="phone-device-island" aria-hidden="true">
            <span className="phone-device-island-lens" />
          </div>

          {/* 屏幕：完整页面，无遮挡 */}
          <div className="phone-device-screen">
            {children}
          </div>

          {/* Home Indicator：底框内 */}
          <div className="phone-device-home" aria-hidden="true" />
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
