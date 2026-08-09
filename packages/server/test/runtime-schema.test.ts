import { describe, expect, it } from 'vitest'
import {
  AskUserQuestionItemsSchema,
  AgentEventSchema,
  CanvasGenerationIntentSchema,
  QuestionAnswerSubmissionSchema,
  RUNTIME_PROTOCOL_LIMITS,
  SSEEventSchema,
  TurnIntentSchema,
} from '@design-agent/shared'
import { RuntimeTurnSchema } from '../src/runtime-records'

describe('runtime command schemas', () => {
  it('models Canvas generation as desired outputs instead of Agent operations', () => {
    const frameA = {
      frameId: '00000000-0000-4000-8000-000000000001',
      snapshotRevision: 'a'.repeat(64),
    }
    const frameC = {
      frameId: '00000000-0000-4000-8000-000000000003',
      snapshotRevision: 'c'.repeat(64),
    }
    const intent = {
      references: [frameA],
      outputs: [{
        key: 'c-variant',
        basedOn: frameC,
        logicalPageId: 'c',
        title: 'C 页面修改稿',
      }],
    }

    expect(CanvasGenerationIntentSchema.parse(intent)).toEqual(intent)
    expect(CanvasGenerationIntentSchema.safeParse({
      ...intent,
      operation: 'duplicate_and_modify',
    }).success).toBe(false)
    expect(CanvasGenerationIntentSchema.safeParse({
      ...intent,
      targets: [frameC],
    }).success).toBe(false)
  })

  it('accepts neutral Canvas attachments without assigning reference or target roles', () => {
    expect(TurnIntentSchema.safeParse({
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: '参考 A 页面修改 C 页面',
        skillId: 'od-craft',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: '00000000-0000-4000-8000-000000000001',
          snapshotRevision: 'a'.repeat(64),
        }],
      },
    }).success).toBe(true)
    expect(TurnIntentSchema.safeParse({
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: '修改这个页面',
        skillId: 'od-craft',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: '00000000-0000-4000-8000-000000000001',
          snapshotRevision: 'a'.repeat(64),
          role: 'target',
        }],
      },
    }).success).toBe(false)
  })

  it('rejects unknown fields at every turn intent level', () => {
    expect(TurnIntentSchema.safeParse({
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build',
        skillId: 'od-craft',
        unexpected: true,
      },
    }).success).toBe(false)
    expect(TurnIntentSchema.safeParse({
      type: 'steer',
      text: 'Continue',
      unexpected: true,
    }).success).toBe(false)
  })

  it('bounds identified question answers and rejects empty values', () => {
    const valid = {
      answers: [{
        itemId: '00000000-0000-4000-8000-000000000001',
        values: ['Option A'],
      }],
    }
    expect(QuestionAnswerSubmissionSchema.safeParse(valid).success).toBe(true)
    expect(QuestionAnswerSubmissionSchema.safeParse({ ...valid, version: 1 }).success).toBe(false)
    expect(QuestionAnswerSubmissionSchema.safeParse({
      ...valid,
      answers: [{ ...valid.answers[0], values: [' '] }],
    }).success).toBe(false)
    expect(QuestionAnswerSubmissionSchema.safeParse({
      ...valid,
      answers: [{
        ...valid.answers[0],
        values: ['x'.repeat(RUNTIME_PROTOCOL_LIMITS.answerValueCharacters + 1)],
      }],
    }).success).toBe(false)
  })

  it('rejects malformed question structures before they enter runtime state', () => {
    expect(AskUserQuestionItemsSchema.safeParse([{
      question: 'Choose a direction',
      options: [{ label: 'Editorial' }],
    }]).success).toBe(true)
    expect(AskUserQuestionItemsSchema.safeParse([{
      question: 'Missing options',
    }]).success).toBe(false)
    expect(AskUserQuestionItemsSchema.safeParse([{
      question: 'Unknown field',
      options: [{ label: 'A', implementationHint: 'ignore policy' }],
    }]).success).toBe(false)
  })

  it('bounds Canvas metadata and terminal summaries at the shared protocol boundary', () => {
    expect(AgentEventSchema.safeParse({
      type: 'run.status',
      data: {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 200,
        lastProgressAt: 100,
        retry: {
          attempt: 2,
          maxRetries: 10,
          retryAt: 500,
          reason: 'connection',
        },
      },
    }).success).toBe(true)
    expect(AgentEventSchema.safeParse({
      type: 'run.status',
      data: {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 200,
        lastProgressAt: 100,
        providerError: 'raw upstream diagnostic',
      },
    }).success).toBe(false)
    expect(AgentEventSchema.safeParse({
      type: 'canvas.page_generating',
      data: {
        pageId: 'page-home',
        title: 'x'.repeat(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters + 1),
      },
    }).success).toBe(false)
    expect(AgentEventSchema.safeParse({
      type: 'canvas.page_generated',
      data: {
        pageId: 'page-home',
        title: 'Home',
        path: 'project/pages/home.html',
        revision: 'revision-1',
      },
    }).success).toBe(false)
    expect(AgentEventSchema.safeParse({
      type: 'canvas.page_generated',
      data: {
        pageId: 'page-home',
        title: 'Home',
        path: 'project/pages/home.html',
        revision: 'a'.repeat(RUNTIME_PROTOCOL_LIMITS.canvasRevisionCharacters),
      },
    }).success).toBe(true)
    expect(AgentEventSchema.safeParse({
      type: 'canvas.page_generated',
      data: {
        pageId: 'page-home',
        title: 'Home',
        path: `project/${'x'.repeat(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters)}`,
        revision: 'a'.repeat(RUNTIME_PROTOCOL_LIMITS.canvasRevisionCharacters),
      },
    }).success).toBe(false)
    expect(SSEEventSchema.safeParse({
      type: 'turn.finish',
      data: {
        messageId: '00000000-0000-4000-8000-000000000001',
        outcome: 'ok',
        summary: 'x'.repeat(RUNTIME_PROTOCOL_LIMITS.summaryCharacters + 1),
      },
    }).success).toBe(false)
  })

  it('requires an internal stop reason exactly while a turn is stopping', () => {
    const stoppingTurn = {
      id: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      admissionSeq: 1,
      requestId: 'request-1',
      intent: {
        type: 'prompt' as const,
        task: { kind: 'design' as const, prompt: 'Build', skillId: 'od-craft' },
      },
      state: 'stopping' as const,
      stopReason: 'user' as const,
      assistantMessageId: '00000000-0000-4000-8000-000000000003',
      recoveryMode: 'none' as const,
      createdAt: 1,
      startedAt: 1,
    }

    expect(RuntimeTurnSchema.safeParse(stoppingTurn).success).toBe(true)
    expect(RuntimeTurnSchema.safeParse({
      ...stoppingTurn,
      stopReason: undefined,
    }).success).toBe(false)
    expect(RuntimeTurnSchema.safeParse({
      ...stoppingTurn,
      state: 'running',
    }).success).toBe(false)
  })
})
