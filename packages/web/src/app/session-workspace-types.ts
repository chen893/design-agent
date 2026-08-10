import type {
  CanvasAttachment,
  PendingQuestion,
  RuntimeEvent,
  SessionBootstrap,
} from '../types.js'
import type { CanvasProjection } from '../features/canvas/canvasReducer.js'

export type ToastShow = (
  type: 'error' | 'success' | 'info',
  message: string,
  detail?: string,
) => void

export type SessionAgentApi = {
  clearCanvas: () => void
  setCanvasProjection: (projection: CanvasProjection) => void
  setPendingQuestion: (question: PendingQuestion | null) => void
  getPendingQuestion: () => PendingQuestion | null
  applyBootstrap: (bootstrap: SessionBootstrap) => void
  handleRuntimeEvent: (event: RuntimeEvent) => void
}

export type PendingConfirm = {
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  action: 'stop-and-new-session'
}

export interface SessionWorkspaceOptions {
  isDemo: boolean
  isEmptyMode: boolean
  showToast: ToastShow
  agent: SessionAgentApi
  pushSessionRoute: (id: string) => void
  setMobileSidebarOpen?: (open: boolean) => void
  onResetPanels?: () => void
  getCanvasAttachments?: () => CanvasAttachment[]
}
