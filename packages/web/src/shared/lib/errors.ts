import { fromHttpFailure, messageForCode, type AppErrorBody, type AppErrorCode } from '@design-agent/shared'
import { ApiError } from '../api/client'

/** Map ApiError / AppErrorBody / unknown to a user-facing toast message. */
export function errorToastMessage(err: unknown, fallback = '操作失败，请稍后重试'): string {
  if (err instanceof ApiError) {
    return err.body?.message ?? err.message
  }
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const body = err as AppErrorBody
    if (typeof body.message === 'string' && body.message) return body.message
  }
  if (err instanceof Error && err.message) return err.message
  return fallback
}

/** Friendly message for a known AppErrorCode (e.g. SSE_DISCONNECTED). */
export function codeToastMessage(code: AppErrorCode): string {
  return messageForCode(code)
}

/** Parse raw HTTP failure text into toast-ready message. */
export function httpFailureMessage(status: number, text: string): string {
  return fromHttpFailure(status, text).message
}
