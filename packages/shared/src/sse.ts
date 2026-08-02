import type { ChatSession, MessageOutcome, SessionOccupancy } from './session.js'
import type { Message, Part } from './message.js'
import type { AppErrorBody, ToolErrorBody } from './errors.js'
import type { DesignDeviceType } from './host-contract.js'

export type { DesignDeviceType } from './host-contract.js'

export interface PageGeneratingData {
  pageId: string
  title: string
  description?: string
  /** Relative html path from .design devMetadata.htmlSrc, e.g. pages/index.html */
  path?: string
  deviceType?: DesignDeviceType
}

export interface PageGeneratedData {
  pageId: string
  path: string
  html: string
  title: string
  deviceType?: DesignDeviceType
}

export interface AskUserQuestionOption {
  label: string
  description?: string
  preview?: string
}

export interface AskUserQuestionItem {
  question: string
  header?: string
  multiSelect?: boolean
  options: AskUserQuestionOption[]
}

export type AskUserQuestionCloseReason = 'answered' | 'cancelled' | 'timeout' | 'superseded'

export interface DesignLibrary {
  id: string
  name: string
  description: string
  thumbnailUrl?: string
  prefix: string
}

export interface CanvasPage {
  pageId: string
  title: string
  description?: string
  status: 'generating' | 'done' | 'error'
  html?: string
  path?: string
  timestamp: number
  error?: string
  deviceType?: DesignDeviceType
}

export interface ContextItem {
  displayType: string
  name: string
  status: 'loading' | 'loaded' | 'ignored'
  uri?: string
  tokens?: number
}

/** Closed SSE event union (v2). No unknown catch-all — new types must extend this union. */
export type SSEEvent =
  | { type: 'message.upsert'; data: { message: Message } }
  | { type: 'part.upsert'; data: { messageId: string; part: Part } }
  | {
      type: 'part.delta'
      data: {
        messageId: string
        partId: string
        field: 'text' | 'reasoning'
        delta: string
      }
    }
  | {
      type: 'turn.finish'
      data: {
        messageId?: string
        summary?: string
        outcome: MessageOutcome
        /**
         * 还有已接纳的排队指令，即将启动 successor turn（对标 OpenCode settle+pendingWake）。
         * 前端应保留 delivery:queued，不要 toast「执行完成」。
         */
        continued?: boolean
        /** 本回合应晋升的排队 user id；缺省且 !continued 时晋升全部 queued */
        promoteMessageIds?: string[]
      }
    }
  | { type: 'ask_user_question'; data: { questions: AskUserQuestionItem[] } }
  | { type: 'ask_user_question.closed'; data: { reason: AskUserQuestionCloseReason } }
  | { type: 'canvas.page_generating'; data: PageGeneratingData }
  | { type: 'canvas.page_generated'; data: PageGeneratedData }
  | {
      type: 'session_status'
      data: {
        occupancy: SessionOccupancy
        session: ChatSession
      }
    }
  | {
      type: 'error'
      data:
        | { scope: 'tool'; toolUseId: string; error: ToolErrorBody }
        | { scope: 'run'; error: AppErrorBody }
    }
  | { type: 'heartbeat'; data: { ts: number } }
