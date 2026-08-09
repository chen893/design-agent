import { useEffect, useRef, useState } from 'react'

interface MeasuredSize {
  width: number
  height: number
}

/**
 * Fits arbitrary preview chrome and content into a scroll container. The outer
 * placeholder uses the transformed size so flex centering and scroll bounds
 * match what the user actually sees.
 */
export function useFitToWidth(fallbackSize: { w: number; h: number }) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const [zoom, setZoom] = useState(1)
  const [contentSize, setContentSize] = useState<MeasuredSize>({
    width: fallbackSize.w,
    height: fallbackSize.h,
  })

  useEffect(() => {
    const container = containerRef.current
    const content = contentRef.current
    if (!container || !content) return

    const update = () => {
      const style = getComputedStyle(container)
      const availableWidth = Math.max(
        1,
        container.clientWidth - pixelValue(style.paddingLeft) - pixelValue(style.paddingRight),
      )
      const availableHeight = Math.max(
        1,
        container.clientHeight - pixelValue(style.paddingTop) - pixelValue(style.paddingBottom),
      )
      const measured = {
        width: Math.max(1, content.offsetWidth, content.scrollWidth),
        height: Math.max(1, content.offsetHeight, content.scrollHeight),
      }
      setContentSize(measured)
      setZoom(Math.min(
        availableWidth / measured.width,
        availableHeight / measured.height,
        1,
      ))
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    observer.observe(content)
    return () => observer.disconnect()
  }, [fallbackSize.h, fallbackSize.w])

  return {
    containerRef,
    contentRef,
    zoom,
    scaledSize: {
      width: contentSize.width * zoom,
      height: contentSize.height * zoom,
    },
  }
}

function pixelValue(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}
