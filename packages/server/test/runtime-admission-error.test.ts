import { describe, expect, it } from 'vitest'
import { projectRuntimeAdmissionError } from '../src/runtime-admission-error'
import { RuntimeAdmissionError } from '../src/runtime-store'

describe('runtime admission error projection', () => {
  it('does not present a stale Canvas selection as a recovery failure', () => {
    const result = projectRuntimeAdmissionError(new RuntimeAdmissionError(
      'INVALID_CANVAS_ATTACHMENT',
      'internal detail',
    ))

    expect(result).toEqual({
      status: 409,
      body: {
        v: 1,
        code: 'VALIDATION',
        message: '所选画布内容已变化，请重新选择后再试',
      },
    })
  })

  it('keeps recovery, queue, size, and request failures distinct', () => {
    expect(projectRuntimeAdmissionError(new RuntimeAdmissionError(
      'INVALID_RECOVERY_SOURCE',
      'internal detail',
    ))).toMatchObject({ status: 409, body: { code: 'RECOVERY_NOT_ALLOWED' } })
    expect(projectRuntimeAdmissionError(new RuntimeAdmissionError(
      'REQUEST_ID_CONFLICT',
      'internal detail',
    ))).toMatchObject({ status: 409, body: { code: 'REQUEST_ID_CONFLICT' } })
    expect(projectRuntimeAdmissionError(new RuntimeAdmissionError(
      'QUEUE_CAPACITY_EXCEEDED',
      'internal detail',
    ))).toMatchObject({ status: 429, body: { code: 'SESSION_QUEUE_FULL' } })
    expect(projectRuntimeAdmissionError(new RuntimeAdmissionError(
      'INTENT_TOO_LARGE',
      'internal detail',
    ))).toMatchObject({ status: 413, body: { code: 'VALIDATION' } })
  })
})
