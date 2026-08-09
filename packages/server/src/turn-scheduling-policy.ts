import type { TurnIntent } from '@design-agent/shared'

/**
 * A steer normally replaces the active direction. A steer attached to a
 * generating Frame is different: it depends on the active producer reaching
 * an immutable snapshot, so interrupting that producer would make the queued
 * turn deterministically block itself.
 */
export function shouldSupersedeActiveTurn(intent: TurnIntent): boolean {
  if (intent.type !== 'steer') return false
  return !(intent.canvasAttachments ?? []).some((attachment) => (
    attachment.kind === 'canvas_frame' && 'producingGenerationId' in attachment
  ))
}
