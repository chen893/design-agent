/** 品牌标识：叠层画板角标 — 单色、几何、可随 currentColor */
export function BrandMark({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* 底层画板 */}
      <rect
        x="2"
        y="3.5"
        width="12.5"
        height="12.5"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.4"
        opacity="0.45"
      />
      {/* 前景页 */}
      <rect
        x="5.5"
        y="4"
        width="12.5"
        height="12.5"
        rx="2.25"
        fill="currentColor"
        opacity="0.18"
      />
      <rect
        x="5.5"
        y="4"
        width="12.5"
        height="12.5"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      {/* 焦点块：右下内容区 */}
      <rect x="9.25" y="9.5" width="5.5" height="4" rx="1" fill="currentColor" />
    </svg>
  )
}
