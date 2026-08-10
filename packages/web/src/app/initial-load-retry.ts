import { ApiError } from '../shared/api/client.js'

export function isTransientInitialLoadFailure(error: unknown): boolean {
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500)
}
