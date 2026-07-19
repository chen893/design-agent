/**
 * 自适应宽度缩放：根据容器宽度与视口逻辑尺寸计算缩放比。
 */
import { useEffect, useRef, useState } from 'react'

export function useFitToWidth(size: { w: number; h: number }, html: string) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [zoom, setZoom] = useState(1)
  const [fitToWidth, setFitToWidth] = useState(true)

  useEffect(() => {
    const el = containerRef.current
    if (!el || !fitToWidth) return
    const update = () => {
      const w = el.clientWidth - 48
      const h = el.clientHeight - 48
      const scaleW = w < size.w ? w / size.w : 1
      const scaleH = h > 0 && h < size.h ? h / size.h : 1
      setZoom(Math.min(scaleW, scaleH, 1))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [size.w, size.h, fitToWidth, html])

  function zoomIn() {
    setFitToWidth(false)
    setZoom(z => Math.min(2, z + 0.1))
  }

  function zoomOut() {
    setFitToWidth(false)
    setZoom(z => Math.max(0.25, z - 0.1))
  }

  function fitToScreen() {
    setFitToWidth(true)
  }

  /** 冻结自适应（保持当前 zoom）：用于拖拽调整视口尺寸时避免缩放补偿 */
  function disableFit() {
    setFitToWidth(false)
  }

  return { containerRef, zoom, fitToWidth, zoomIn, zoomOut, fitToScreen, disableFit }
}
