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
    ? <span className="text-[11px] tabular-nums tracking-normal text-[var(--color-text-faint)]">{sizeLabel}</span>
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
        <div className="rounded-[24px] bg-[#1a1a1c] p-3 shadow-[0_25px_70px_rgba(0,0,0,0.28)] ring-1 ring-black/10">
          <div className="overflow-hidden rounded-[16px] bg-white">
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
        <div className="overflow-hidden rounded-[var(--radius-xl)] bg-[#1c1c1e] shadow-[0_28px_70px_rgba(0,0,0,0.3)] ring-1 ring-black/10">
          <div className="flex h-9 items-center gap-2 border-b border-white/10 bg-[#2a2a2c] px-3">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" aria-hidden="true" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" aria-hidden="true" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" aria-hidden="true" />
            <span className="ml-2 max-w-[50vw] truncate text-[11px] tracking-normal text-white/45">{title || 'Preview'}</span>
          </div>
          <div className="bg-white">{children}</div>
        </div>
        {sizeHint}
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="overflow-hidden rounded-[var(--radius-lg)] bg-white shadow-[var(--elevation-overlay)] ring-1 ring-[var(--color-border-base)]">
        {children}
      </div>
      {sizeHint}
    </div>
  )
}
