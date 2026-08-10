import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface MenuPosition {
  bottom: number
  left: number
}

export function anchoredMenuPosition(
  triggerBounds: Pick<DOMRect, 'left' | 'top'>,
  viewportHeight: number,
): MenuPosition {
  return {
    bottom: viewportHeight - triggerBounds.top + 8,
    left: triggerBounds.left,
  }
}

export function useAnchoredMenuPosition(open: boolean) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    setMenuPosition(anchoredMenuPosition(
      trigger.getBoundingClientRect(),
      window.innerHeight,
    ))
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null)
      return
    }
    updateMenuPosition()
    window.addEventListener('resize', updateMenuPosition)
    window.addEventListener('scroll', updateMenuPosition, true)
    return () => {
      window.removeEventListener('resize', updateMenuPosition)
      window.removeEventListener('scroll', updateMenuPosition, true)
    }
  }, [open, updateMenuPosition])

  return { triggerRef, menuPosition }
}
