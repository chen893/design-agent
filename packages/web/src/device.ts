/**
 * 设备视口尺寸与画布卡片比例。
 *
 * 职责（SRP）：集中管理预览设备类型、逻辑像素尺寸、优先端文案与卡片定形。
 */
import type { DesignDeviceType, DesignPreviewFrame } from '@design-agent/shared'

export type DeviceType = 'desktop' | 'tablet' | 'mobile'

/** 预览视口：预设设备或自定义像素 */
export type PreviewViewport =
  | { kind: 'preset'; device: DeviceType }
  | { kind: 'custom'; w: number; h: number }

export const DEVICE_SIZES: Record<DeviceType, { w: number; h: number; label: string }> = {
  desktop: { w: 1280, h: 800, label: '桌面端' },
  tablet: { w: 768, h: 1024, label: '平板' },
  mobile: { w: 375, h: 812, label: '移动端' },
}

/** 将项目 deviceType 归一为预览预设（freeSize → desktop 默认） */
export function toPreviewDevice(dt: DesignDeviceType | undefined): DeviceType {
  if (dt === 'mobile') return 'mobile'
  if (dt === 'tablet') return 'tablet'
  return 'desktop'
}

/** 优先端展示文案 */
export function primaryDeviceLabel(dt: DesignDeviceType | undefined): string {
  switch (dt) {
    case 'mobile':
      return '移动优先'
    case 'tablet':
      return '平板优先'
    case 'freeSize':
      return '自定义尺寸'
    case 'desktop':
    default:
      return '桌面优先'
  }
}

/** 画布卡片外框尺寸（逻辑像素）：mobile 竖卡，desktop/tablet 横卡 */
export function cardAspectFor(dt: DesignDeviceType | undefined): { w: number; h: number } {
  if (dt === 'mobile') return { w: 200, h: 360 }
  if (dt === 'tablet') return { w: 220, h: 300 }
  // desktop / freeSize / undefined
  return { w: 280, h: 180 }
}

/** 解析预览 iframe 逻辑像素 */
export function resolvePreviewSize(
  viewport: PreviewViewport,
): { w: number; h: number } {
  if (viewport.kind === 'custom') {
    return {
      w: Math.max(200, Math.min(3840, Math.round(viewport.w))),
      h: Math.max(200, Math.min(2160, Math.round(viewport.h))),
    }
  }
  return DEVICE_SIZES[viewport.device]
}

/** DeviceFrame 形态 */
export function frameKindFor(
  viewport: PreviewViewport,
  projectDeviceType?: DesignDeviceType,
  previewFrame: DesignPreviewFrame = 'host',
): 'phone' | 'laptop' | 'tablet' | 'plain' {
  if (viewport.kind === 'custom' || previewFrame === 'none') return 'plain'
  if (viewport.device === 'mobile') return 'phone'
  if (viewport.device === 'tablet') return 'tablet'
  if (projectDeviceType === 'freeSize') return 'plain'
  return 'laptop'
}

/**
 * 旋转尺寸：交换宽高，用于设备预览横竖屏切换。
 */
export function rotateSize(size: { w: number; h: number }): { w: number; h: number } {
  return { w: size.h, h: size.w }
}

export function parseDesignDeviceType(raw: unknown): DesignDeviceType | undefined {
  if (raw === 'desktop' || raw === 'tablet' || raw === 'mobile' || raw === 'freeSize') return raw
  return undefined
}
