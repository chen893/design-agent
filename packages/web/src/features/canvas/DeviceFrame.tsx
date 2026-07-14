/**
 * 设备外框：手机 / 电脑窗口 / 平板 / 纯屏幕板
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
  sizeLabel: string
  children: ReactNode
}) {
  if (kind === 'phone') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="relative rounded-[2.25rem] bg-[#1a1a1a] p-[10px] shadow-[0_25px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/10">
          {/* 动态岛 */}
          <div className="pointer-events-none absolute left-1/2 top-[18px] z-10 h-[22px] w-[90px] -translate-x-1/2 rounded-full bg-black" aria-hidden="true" />
          <div className="overflow-hidden rounded-[1.75rem] bg-white">
            {children}
          </div>
          {/* Home 指示条 */}
          <div className="pointer-events-none absolute bottom-[14px] left-1/2 z-10 h-[4px] w-[100px] -translate-x-1/2 rounded-full bg-white/35" aria-hidden="true" />
        </div>
        <span className="text-[11px] tabular-nums text-white/40">{sizeLabel}</span>
      </div>
    )
  }

  if (kind === 'tablet') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-[1.5rem] bg-[#1a1a1a] p-[12px] shadow-[0_25px_80px_rgba(0,0,0,0.5)] ring-1 ring-white/10">
          <div className="overflow-hidden rounded-[1rem] bg-white">
            {children}
          </div>
        </div>
        <span className="text-[11px] tabular-nums text-white/40">{sizeLabel}</span>
      </div>
    )
  }

  if (kind === 'laptop') {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="overflow-hidden rounded-xl bg-[#1c1c1e] shadow-[0_30px_90px_rgba(0,0,0,0.55)] ring-1 ring-white/10">
          {/* 窗口条 */}
          <div className="flex h-9 items-center gap-2 border-b border-white/8 bg-[#2a2a2c] px-3">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" aria-hidden="true" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" aria-hidden="true" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" aria-hidden="true" />
            <span className="ml-2 truncate text-[11px] text-white/45">{title || 'Preview'}</span>
          </div>
          <div className="bg-white">{children}</div>
        </div>
        <span className="text-[11px] tabular-nums text-white/40">{sizeLabel}</span>
      </div>
    )
  }

  // plain / custom
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="overflow-hidden rounded-lg bg-white shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/10">
        {children}
      </div>
      <span className="text-[11px] tabular-nums text-white/40">{sizeLabel}</span>
    </div>
  )
}
