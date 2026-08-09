import { appError } from '@design-agent/shared'
import type { RuntimeAdmissionError } from './runtime-store.js'

export function projectRuntimeAdmissionError(error: RuntimeAdmissionError) {
  switch (error.code) {
    case 'INTENT_TOO_LARGE':
      return { status: 413, body: appError('VALIDATION', '指令内容过大') }
    case 'QUEUE_CAPACITY_EXCEEDED':
      return { status: 429, body: appError('SESSION_QUEUE_FULL') }
    case 'REQUEST_ID_CONFLICT':
      return { status: 409, body: appError('REQUEST_ID_CONFLICT') }
    case 'INVALID_STEER_CONTEXT':
      return { status: 409, body: appError('VALIDATION', '追加指令缺少可继续的设计任务') }
    case 'INVALID_CANVAS_ATTACHMENT':
      return { status: 409, body: appError('VALIDATION', '所选画布内容已变化，请重新选择后再试') }
    case 'INVALID_RECOVERY_SOURCE':
      return { status: 409, body: appError('RECOVERY_NOT_ALLOWED') }
  }
}
