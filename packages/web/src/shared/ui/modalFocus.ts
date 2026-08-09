const MODAL_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function modalTabTargetIndex(
  activeIndex: number,
  focusableCount: number,
  backwards: boolean,
): number | undefined {
  if (focusableCount <= 0) return undefined
  if (activeIndex < 0) return backwards ? focusableCount - 1 : 0
  if (backwards && activeIndex === 0) return focusableCount - 1
  if (!backwards && activeIndex === focusableCount - 1) return 0
  return undefined
}

export function trapModalTab(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  dialog: HTMLElement,
): void {
  if (event.key !== 'Tab') return
  const focusable = Array.from(
    dialog.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR),
  ).filter(isFocusable)
  if (focusable.length === 0) {
    event.preventDefault()
    dialog.focus({ preventScroll: true })
    return
  }
  const activeIndex = focusable.indexOf(document.activeElement as HTMLElement)
  const targetIndex = modalTabTargetIndex(activeIndex, focusable.length, event.shiftKey)
  if (targetIndex === undefined) return
  event.preventDefault()
  focusable[targetIndex]?.focus({ preventScroll: true })
}

export function activateBodyModal(dialog: HTMLElement): () => void {
  const background = Array.from(document.body.children)
    .filter((element): element is HTMLElement => (
      element instanceof HTMLElement
      && element !== dialog
      && !element.contains(dialog)
    ))
    .map((element) => ({ element, inert: element.inert }))

  for (const { element } of background) element.inert = true

  const keepFocusInside = (event: FocusEvent) => {
    if (event.target instanceof Node && dialog.contains(event.target)) return
    if (dialog.isConnected) dialog.focus({ preventScroll: true })
  }
  document.addEventListener('focusin', keepFocusInside)
  dialog.focus({ preventScroll: true })

  return () => {
    document.removeEventListener('focusin', keepFocusInside)
    for (const { element, inert } of background) {
      if (element.isConnected) element.inert = inert
    }
  }
}

function isFocusable(element: HTMLElement): boolean {
  if (element.tabIndex < 0 || element.hasAttribute('disabled') || element.closest('[inert]')) {
    return false
  }
  if (element.getAttribute('aria-hidden') === 'true') return false
  const style = window.getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden'
}
