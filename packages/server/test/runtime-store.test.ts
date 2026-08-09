import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { messageForToolErrorCode, type AgentEvent } from '@design-agent/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeAdmissionError, RuntimeStore } from '../src/runtime-store'

let root = ''
let databasePath = ''
let store: RuntimeStore
const PROJECT_REVISION = '0123456789abcdef'.repeat(4)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'design-agent-runtime-'))
  databasePath = join(root, 'runtime.sqlite')
  store = new RuntimeStore(databasePath)
})

afterEach(async () => {
  store.close()
  await rm(root, { recursive: true, force: true })
})

describe('RuntimeStore', () => {
  it('fails explicitly instead of guessing when the database schema is newer', () => {
    const path = join(root, 'future.sqlite')
    const database = new DatabaseSync(path)
    database.exec('PRAGMA user_version = 999')
    database.close()

    expect(() => new RuntimeStore(path)).toThrow(/schema 999 is newer/)
  })

  it('rejects every non-current legacy schema instead of migrating it', () => {
    const path = join(root, 'legacy.sqlite')
    const database = new DatabaseSync(path)
    database.exec('PRAGMA user_version = 1')
    database.close()

    expect(() => new RuntimeStore(path)).toThrow(/schema 1 is not supported/)
  })

  it('generates a title only for sessions created without an explicit title', () => {
    const automatic = store.createSession({ workspacePath: join(root, 'automatic') })
    const explicit = store.createSession({
      title: '新建设计',
      workspacePath: join(root, 'explicit'),
    })
    const prompt = 'Build a detailed operations dashboard for the support team'

    store.admitTurn({
      sessionId: automatic.id,
      requestId: 'automatic-title',
      intent: { type: 'prompt', task: { kind: 'design', prompt, skillId: 'od-craft' } },
    })
    store.admitTurn({
      sessionId: explicit.id,
      requestId: 'explicit-title',
      intent: { type: 'prompt', task: { kind: 'design', prompt, skillId: 'od-craft' } },
    })

    expect(store.requireSession(automatic.id).title).toBe('Build a detailed operati...')
    expect(store.requireSession(explicit.id).title).toBe('新建设计')
  })

  it('admits a turn and its user message exactly once', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const input = {
      sessionId: session.id,
      requestId: 'request-1',
      intent: {
        type: 'prompt' as const,
        task: { kind: 'design' as const, prompt: 'Build a page', skillId: 'od-craft' },
      },
    }

    const first = store.admitTurn(input)
    const duplicate = store.admitTurn(input)
    store.claimNextTurn(session.id)
    const bootstrap = store.bootstrap(session.id)

    expect(duplicate.turn.id).toBe(first.turn.id)
    expect(duplicate.admitted).toBe(false)
    expect(bootstrap.messages).toHaveLength(2)
    expect(bootstrap.turns).toHaveLength(1)
    const events = store.eventsAfter(session.id, 0)
    expect(bootstrap.cursor).toBe(events.at(-1)?.seq)
    expect(events.map((event) => event.type)).toEqual([
      'message.upsert',
      'canvas.generation.upsert',
      'message.upsert',
    ])
    expect(events.filter((event) => (
      event.type === 'message.upsert' && event.data.message.role === 'user'
    ))).toHaveLength(1)
  })

  it('replays the latest status for the active turn and omits it after terminalization', () => {
    const session = store.createSession({ title: 'Status', workspacePath: join(root, 'workspace') })
    const admitted = store.admitTurn({
      sessionId: session.id,
      requestId: 'status-request',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build a page', skillId: 'od-craft' },
      },
    })
    store.claimNextTurn(session.id)
    store.markTurnRunning(admitted.turn.id)
    store.recordAgentEvent(admitted.turn.id, {
      type: 'run.status',
      data: {
        phase: 'requesting',
        health: 'healthy',
        lastTransportAt: 200,
        lastProgressAt: 100,
      },
    })
    store.recordAgentEvent(admitted.turn.id, {
      type: 'run.status',
      data: {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 300,
        lastProgressAt: 100,
        retry: {
          attempt: 1,
          maxRetries: 10,
          retryAt: 400,
          reason: 'connection',
        },
      },
    })

    expect(store.bootstrap(session.id).runStatus).toMatchObject({
      turnId: admitted.turn.id,
      status: { phase: 'retrying', lastTransportAt: 300, lastProgressAt: 100 },
    })

    store.finishTurn(admitted.turn.id, {
      state: 'failed',
      recoveryMode: 'restart_with_context',
      failure: { kind: 'provider_error', message: 'Model disconnected' },
      resultReason: 'provider_error',
    })
    expect(store.bootstrap(session.id).runStatus).toBeUndefined()
  })

  it('rejects reusing an idempotency key with a different intent', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
    })

    expect(() => store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'steer', text: 'Different payload' },
    })).toThrowError(RuntimeAdmissionError)
  })

  it('rejects a steer that has no prompt context', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })

    expect(() => store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'steer', text: 'Change the layout' },
    })).toThrowError(RuntimeAdmissionError)
    expect(store.bootstrap(session.id).turns).toEqual([])
  })

  it('claims one active turn and preserves FIFO across restart', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
    }).turn
    const second = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-2',
      intent: { type: 'steer', text: 'Second' },
    }).turn

    expect(store.claimNextTurn(session.id)?.id).toBe(first.id)
    expect(store.claimNextTurn(session.id)).toBeUndefined()
    store.finishTurn(first.id, {
      state: 'interrupted',
      recoveryMode: 'resume',
      resultReason: 'interrupted',
    })
    store.close()

    store = new RuntimeStore(join(root, 'runtime.sqlite'))
    expect(store.claimNextTurn(session.id)?.id).toBe(second.id)
  })

  it('uses admission order when wall-clock timestamps are identical', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
      const first = store.admitTurn({
        sessionId: session.id,
        requestId: 'same-time-1',
        intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
      }).turn
      const second = store.admitTurn({
        sessionId: session.id,
        requestId: 'same-time-2',
        intent: { type: 'steer', text: 'Second' },
      }).turn

      expect([first.admissionSeq, second.admissionSeq]).toEqual([1, 2])
      expect(store.claimNextTurn(session.id)?.id).toBe(first.id)
    } finally {
      clock.mockRestore()
    }
  })

  it('bootstraps messages in admission order when the wall clock regresses', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
      const first = store.admitTurn({
        sessionId: session.id,
        requestId: 'clock-first',
        intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
      }).turn
      clock.mockReturnValue(11_000)
      const second = store.admitTurn({
        sessionId: session.id,
        requestId: 'clock-second',
        intent: { type: 'steer', text: 'Second' },
      }).turn

      clock.mockReturnValue(5_000)
      expect(store.claimNextTurn(session.id)?.id).toBe(first.id)
      store.finishTurn(first.id, {
        state: 'succeeded',
        recoveryMode: 'none',
        resultReason: 'success',
      })
      expect(store.claimNextTurn(session.id)?.id).toBe(second.id)

      expect(store.bootstrap(session.id).messages.map((message) => message.id)).toEqual([
        first.userMessageId,
        first.assistantMessageId,
        second.userMessageId,
        second.assistantMessageId,
      ])
    } finally {
      clock.mockRestore()
    }
  })

  it('never moves session updatedAt backwards when the clock regresses', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
      clock.mockReturnValue(5_000)
      expect(store.updateSession(session.id, { title: 'Updated' })?.updatedAt).toBe(10_000)
    } finally {
      clock.mockRestore()
    }
  })

  it('rejects finishing a queued turn', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'queued-finish',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn

    expect(() => store.finishTurn(turn.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })).toThrow(/Only an active turn/)
    expect(store.requireTurn(turn.id).state).toBe('queued')
  })

  it('persists provider identity before a successor is claimed', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
    }).turn
    store.admitTurn({
      sessionId: session.id,
      requestId: 'request-2',
      intent: { type: 'steer', text: 'Second' },
    })
    store.claimNextTurn(session.id)
    store.updateProviderSessionId(first.id, 'provider-session-1')
    store.finishTurn(first.id, {
      state: 'interrupted',
      recoveryMode: 'resume',
      resultReason: 'interrupted',
    })

    const successor = store.claimNextTurn(session.id)
    expect(successor?.providerSessionId).toBe('provider-session-1')
  })

  it('inherits provider identity across prompts with the same task selection', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'same-selection-1',
      intent: {
        type: 'prompt',
        task: {
          kind: 'design',
          prompt: 'Build the dashboard',
          skillId: 'od-craft',
          designLibraryId: 'library-1',
        },
      },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(first.id, {
      state: 'succeeded',
      providerSessionId: 'provider-session-1',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'same-selection-2',
      intent: {
        type: 'prompt',
        task: {
          kind: 'design',
          prompt: 'Add an audit log',
          skillId: 'od-craft',
          designLibraryId: 'library-1',
        },
      },
    })

    expect(store.claimNextTurn(session.id)?.providerSessionId).toBe('provider-session-1')
  })

  it('starts a fresh provider conversation after the user stops a turn', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const stopped = store.admitTurn({
      sessionId: session.id,
      requestId: 'user-stopped-provider',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(stopped.id, {
      state: 'cancelled',
      providerSessionId: 'provider-session-stopped',
      recoveryMode: 'none',
      resultReason: 'user_stop',
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'fresh-after-stop',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Try the dashboard again', skillId: 'od-craft' },
      },
    })

    expect(store.claimNextTurn(session.id)?.providerSessionId).toBeUndefined()
  })

  it.each([
    {
      name: 'design Skill',
      first: {
        kind: 'design' as const,
        prompt: 'Build the dashboard',
        skillId: 'od-craft',
      },
      second: {
        kind: 'design' as const,
        prompt: 'Refine the dashboard',
        skillId: 'claude-design',
      },
    },
    {
      name: 'design library',
      first: {
        kind: 'design' as const,
        prompt: 'Build the dashboard',
        skillId: 'od-craft',
        designLibraryId: 'library-1',
      },
      second: {
        kind: 'design' as const,
        prompt: 'Refine the dashboard',
        skillId: 'od-craft',
        designLibraryId: 'library-2',
      },
    },
  ])('keeps the provider conversation when the $name changes', ({ first, second }) => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const source = store.admitTurn({
      sessionId: session.id,
      requestId: `selection-source-${first.kind}-${first.prompt}`,
      intent: { type: 'prompt', task: first },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(source.id, {
      state: 'succeeded',
      providerSessionId: 'provider-session-1',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: `selection-successor-${second.kind}-${second.prompt}`,
      intent: { type: 'prompt', task: second },
    })

    expect(store.claimNextTurn(session.id)?.providerSessionId).toBe('provider-session-1')
  })

  it('starts a new provider conversation when the task kind changes', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'design-origin',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(first.id, {
      state: 'succeeded',
      providerSessionId: 'provider-session-1',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'authoring-successor',
      intent: {
        type: 'prompt',
        task: { kind: 'skill_authoring', prompt: 'Create a reusable design Skill' },
      },
    })

    expect(store.claimNextTurn(session.id)?.providerSessionId).toBeUndefined()
  })

  it('answers a question UUID only once', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask me', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const question = store.openQuestion(turn.id, [{
      question: 'Choose',
      options: [{ label: 'A' }, { label: 'B' }],
    }], Date.now() + 60_000)

    expect(store.bootstrap(session.id).runStatus?.status).toMatchObject({
      phase: 'waiting_for_user',
      health: 'healthy',
    })

    const answer = [{ itemId: question.items[0]!.id, values: ['A'] }]
    expect(store.answerQuestion(randomUUID(), answer)).toBeUndefined()
    expect(store.answerQuestion(question.id, answer)?.sdkAnswers).toEqual(['A'])
    expect(store.answerQuestion(question.id, answer)).toBeUndefined()
    expect(store.bootstrap(session.id).runStatus?.status).toMatchObject({
      phase: 'requesting',
      health: 'healthy',
    })
    expect(store.answeredQuestionsForTurn(turn.id)).toEqual([{
      id: question.id,
      turnId: turn.id,
      items: [{ id: question.items[0]!.id, question: 'Choose' }],
      answers: answer,
    }])
  })

  it('rejects a question that races with turn shutdown', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask me', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.markTurnStopping(turn.id, 'shutdown')

    expect(() => store.openQuestion(turn.id, [{
      question: 'Too late?',
      options: [{ label: 'Yes' }, { label: 'No' }],
    }], Date.now() + 60_000)).toThrow(/no longer accepts questions/)
    expect(store.pendingQuestion(session.id)).toBeUndefined()
  })

  it('moves a turn to stopping when a question is cancelled', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask me', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const question = store.openQuestion(turn.id, [{
      question: 'Choose',
      options: [{ label: 'A' }],
    }], Date.now() + 60_000)

    expect(store.requireTurn(turn.id).state).toBe('waiting_for_user')
    expect(store.closeQuestion(question.id, 'cancelled')).toBe(true)
    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'stopping',
      stopReason: 'user',
    })
  })

  it('keeps the first durable stop reason when question closure races with shutdown', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'question-shutdown-race',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask me', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const question = store.openQuestion(turn.id, [{
      question: 'Choose',
      options: [{ label: 'A' }],
    }], Date.now() + 60_000)

    store.markTurnStopping(turn.id, 'shutdown')
    expect(store.closeQuestion(question.id, 'cancelled')).toBe(true)

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'stopping',
      stopReason: 'shutdown',
    })
  })

  it('replays every event after a bootstrap cursor', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const cursor = store.bootstrap(session.id).cursor
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)

    const replay = store.eventsAfter(session.id, cursor)
    expect(replay.map((event) => event.seq)).toEqual(
      replay.map((_, index) => cursor + index + 1),
    )
    expect(replay.map((event) => event.type)).toEqual([
      'message.upsert',
      'canvas.generation.upsert',
      'message.upsert',
    ])
    expect(replay.every((event, index) => index === 0 || event.seq > replay[index - 1]!.seq)).toBe(true)
    expect(replay.some((event) => event.turnId === turn.id)).toBe(true)
  })

  it('reconciles only in-flight turns and keeps queued work', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const active = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
    }).turn
    const queued = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-2',
      intent: { type: 'steer', text: 'Second' },
    }).turn
    store.claimNextTurn(session.id)

    const reconciled = store.reconcileInterruptedTurns()

    expect(reconciled.map((turn) => turn.id)).toEqual([active.id])
    expect(store.getTurn(active.id)).toMatchObject({
      state: 'interrupted',
      recoveryMode: 'restart_with_context',
      resultReason: 'shutdown',
    })
    expect(store.getTurn(queued.id)).toMatchObject({ state: 'queued' })
  })

  it.each([
    {
      stopReason: 'user' as const,
      providerSessionId: undefined,
      expected: {
        state: 'cancelled',
        recoveryMode: 'none',
        resultReason: 'user_stop',
      },
    },
    {
      stopReason: 'superseded' as const,
      providerSessionId: 'provider-superseded',
      expected: {
        state: 'interrupted',
        recoveryMode: 'resume',
        resultReason: 'superseded',
      },
    },
    {
      stopReason: 'shutdown' as const,
      providerSessionId: undefined,
      expected: {
        state: 'interrupted',
        recoveryMode: 'restart_with_context',
        resultReason: 'shutdown',
      },
    },
    {
      stopReason: 'question_timeout' as const,
      providerSessionId: 'provider-question-timeout',
      expected: {
        state: 'failed',
        recoveryMode: 'requires_user_input',
        resultReason: 'question_timeout',
        failure: {
          kind: 'question_timeout',
          message: '等待回答超时，本轮已停止',
        },
      },
    },
  ])('reconciles a durable $stopReason intent after restart', ({
    stopReason,
    providerSessionId,
    expected,
  }) => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, stopReason) })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: `reconcile-${stopReason}`,
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    if (providerSessionId) store.updateProviderSessionId(turn.id, providerSessionId)
    if (stopReason === 'question_timeout') {
      const question = store.openQuestion(turn.id, [{
        question: 'Choose',
        options: [{ label: 'A' }],
      }], Date.now() + 60_000)
      expect(store.closeQuestion(question.id, 'timeout')).toBe(true)
    } else {
      store.markTurnStopping(turn.id, stopReason)
    }
    expect(store.requireTurn(turn.id)).toMatchObject({ state: 'stopping', stopReason })
    store.close()

    store = new RuntimeStore(databasePath)
    expect(store.requireTurn(turn.id)).toMatchObject({ state: 'stopping', stopReason })
    expect(store.reconcileInterruptedTurns()).toHaveLength(1)

    const reconciled = store.requireTurn(turn.id)
    expect(reconciled).toMatchObject(expected)
    expect(reconciled).not.toHaveProperty('stopReason')
  })

  it('ignores a late finalizer after a terminal result', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'First', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(turn.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
      summary: 'Done',
    })

    store.finishTurn(turn.id, {
      state: 'failed',
      recoveryMode: 'restart_with_context',
      resultReason: 'agent_error',
      failure: { kind: 'agent_error', message: 'Late failure' },
    })

    expect(store.getTurn(turn.id)).toMatchObject({ state: 'succeeded', recoveryMode: 'none' })
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({ outcome: 'ok' })
  })

  it('rejects malformed answers without closing the question', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const question = store.openQuestion(turn.id, [{
      question: 'Choose',
      options: [{ label: 'A' }],
    }], Date.now() + 60_000)

    expect(store.answerQuestion(question.id, [{
      itemId: question.items[0]!.id,
      values: [null as unknown as string],
    }])).toBeUndefined()
    expect(store.getQuestion(question.id)).toEqual(question)
  })

  it('requires one unique answer for every question item', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Ask', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const question = store.openQuestion(turn.id, [
      { question: 'Single', options: [{ label: 'A' }] },
      { question: 'Multiple', multiSelect: true, options: [{ label: 'B' }, { label: 'C' }] },
    ], Date.now() + 60_000)
    const first = question.items[0]!.id
    const second = question.items[1]!.id

    expect(store.answerQuestion(question.id, [{ itemId: first, values: ['A'] }])).toBeUndefined()
    expect(store.answerQuestion(question.id, [
      { itemId: first, values: ['A'] },
      { itemId: first, values: ['B'] },
    ])).toBeUndefined()
    expect(store.answerQuestion(question.id, [
      { itemId: first, values: ['A', 'B'] },
      { itemId: second, values: ['B'] },
    ])).toBeUndefined()
    expect(store.answerQuestion(question.id, [
      { itemId: first, values: ['A'] },
      { itemId: second, values: ['B', 'B'] },
    ])).toBeUndefined()

    expect(store.answerQuestion(question.id, [
      { itemId: second, values: ['B', 'C'] },
      { itemId: first, values: ['A'] },
    ])?.sdkAnswers).toEqual(['A', 'B, C'])
  })

  it('rejects recovery of another session or a non-recoverable turn', () => {
    const firstSession = store.createSession({ title: 'First', workspacePath: join(root, 'first') })
    const secondSession = store.createSession({ title: 'Second', workspacePath: join(root, 'second') })
    const source = store.admitTurn({
      sessionId: firstSession.id,
      requestId: 'source',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn

    expect(() => store.admitTurn({
      sessionId: secondSession.id,
      requestId: 'cross-session',
      intent: { type: 'recover', sourceTurnId: source.id },
    })).toThrowError(RuntimeAdmissionError)

    store.claimNextTurn(firstSession.id)
    store.finishTurn(source.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    expect(() => store.admitTurn({
      sessionId: firstSession.id,
      requestId: 'already-succeeded',
      intent: { type: 'recover', sourceTurnId: source.id },
    })).toThrowError(RuntimeAdmissionError)
  })

  it('rejects recovery when the source is no longer the latest turn', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const source = store.admitTurn({
      sessionId: session.id,
      requestId: 'source',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(source.id, {
      state: 'failed',
      recoveryMode: 'restart_with_context',
      resultReason: 'agent_error',
      failure: { kind: 'agent_error', message: 'Failed' },
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'newer',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Start over', skillId: 'od-craft' } },
    })

    expect(() => store.admitTurn({
      sessionId: session.id,
      requestId: 'stale-recovery',
      intent: { type: 'recover', sourceTurnId: source.id },
    })).toThrowError(RuntimeAdmissionError)
  })

  it('uses recovery mode rather than blindly inheriting the latest provider identity', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const source = store.admitTurn({
      sessionId: session.id,
      requestId: 'source',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(source.id, {
      state: 'failed',
      providerSessionId: 'provider-session-1',
      recoveryMode: 'restart_with_context',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'recover',
      intent: { type: 'recover', sourceTurnId: source.id },
    })

    expect(store.claimNextTurn(session.id)?.providerSessionId).toBeUndefined()
  })

  it('does not resurrect an older provider identity across a direct-predecessor barrier', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'provider-source',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(first.id, {
      state: 'failed',
      providerSessionId: 'stale-provider-id',
      recoveryMode: 'restart_with_context',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })
    const recovery = store.admitTurn({
      sessionId: session.id,
      requestId: 'provider-recovery',
      intent: { type: 'recover', sourceTurnId: first.id },
    }).turn
    expect(store.claimNextTurn(session.id)?.providerSessionId).toBeUndefined()
    store.finishTurn(recovery.id, {
      state: 'interrupted',
      recoveryMode: 'restart_with_context',
      resultReason: 'interrupted',
    })
    const successor = store.admitTurn({
      sessionId: session.id,
      requestId: 'after-barrier',
      intent: { type: 'steer', text: 'Try again' },
    }).turn

    expect(store.claimNextTurn(session.id)?.id).toBe(successor.id)
    expect(store.requireTurn(successor.id).providerSessionId).toBeUndefined()
  })

  it('drops late agent events after a turn is terminal', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(turn.id, {
      state: 'cancelled',
      recoveryMode: 'none',
      resultReason: 'user_stop',
    })
    const cursor = store.bootstrap(session.id).cursor

    expect(store.recordAgentEvent(turn.id, {
      type: 'part.delta',
      data: { messageId: turn.assistantMessageId, partId: 'late', field: 'text', delta: 'late' },
    })).toBeUndefined()
    expect(store.bootstrap(session.id).cursor).toBe(cursor)
  })

  it('requires the Server to claim a turn before accepting Agent parts', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'queued-agent-event',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn

    expect(() => store.recordAgentEvent(turn.id, {
      type: 'part.delta',
      data: {
        messageId: turn.assistantMessageId,
        partId: 'unclaimed',
        field: 'text',
        delta: 'must not create an assistant message',
      },
    })).toThrow(/not active/)
    expect(store.bootstrap(session.id).messages).toHaveLength(1)
    expect(store.bootstrap(session.id).messages[0]?.role).toBe('user')
  })

  it('rejects server-owned or cross-turn events from the Agent boundary', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)

    expect(() => store.recordAgentEvent(turn.id, {
      type: 'turn.finish',
      data: { messageId: turn.assistantMessageId, outcome: 'ok' },
    })).toThrow()
    expect(() => store.recordAgentEvent(turn.id, {
      type: 'message.upsert',
      data: {
        message: {
          id: turn.assistantMessageId,
          sessionId: session.id,
          role: 'assistant',
          parts: [],
          createdAt: Date.now(),
        },
      },
    })).toThrow()
    expect(() => store.recordAgentEvent(turn.id, {
      type: 'part.delta',
      data: { messageId: randomUUID(), partId: 'other', field: 'text', delta: 'wrong turn' },
    })).toThrow(/does not belong/)
  })

  it('rejects deltas whose field conflicts with an existing part type', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'delta-type',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-part',
          type: 'tool',
          toolUseId: 'tool-use-1',
          name: 'Read',
          state: { status: 'running', input: { path: 'project/index.html' } },
        },
      },
    })
    const cursor = store.bootstrap(session.id).cursor

    expect(() => store.recordAgentEvent(turn.id, {
      type: 'part.delta',
      data: {
        messageId: turn.assistantMessageId,
        partId: 'tool-part',
        field: 'text',
        delta: 'invalid',
      },
    })).toThrow(/conflicts with part/)
    expect(store.bootstrap(session.id).cursor).toBe(cursor)
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [expect.objectContaining({ id: 'tool-part', type: 'tool' })],
    })
    expect(() => store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: { id: 'tool-part', type: 'text', text: 'replacement' },
      },
    })).toThrow(/cannot change type/)
    expect(() => store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-part',
          type: 'tool',
          toolUseId: 'different-tool-use',
          name: 'Write',
          state: { status: 'pending', input: {} },
        },
      },
    })).toThrow(/identity cannot change/)
  })

  it('enforces monotonic tool part state transitions', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'tool-state-transition',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const upsertToolState = (
      status: 'pending' | 'running' | 'completed' | 'error' | 'stopped',
    ) => store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-part',
          type: 'tool',
          toolUseId: 'tool-use-1',
          name: 'Read',
          state: status === 'completed'
            ? { status, input: { path: 'project/index.html' }, output: 'done' }
            : status === 'error'
              ? { status, input: { path: 'project/index.html' }, error: 'failed' }
              : { status, input: { path: 'project/index.html' } },
        },
      },
    })

    upsertToolState('pending')
    upsertToolState('running')
    expect(() => upsertToolState('pending')).toThrow(/cannot transition from running to pending/)
    upsertToolState('completed')
    const cursor = store.bootstrap(session.id).cursor

    expect(() => upsertToolState('running')).toThrow(/cannot transition from completed to running/)
    expect(() => upsertToolState('error')).toThrow(/cannot transition from completed to error/)
    expect(store.bootstrap(session.id).cursor).toBe(cursor)
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [expect.objectContaining({
        id: 'tool-part',
        state: expect.objectContaining({ status: 'completed' }),
      })],
    })
  })

  it('allows a pending streamed tool to rebind before execution and locks identity afterwards', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'pending-tool-rebind',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const upsert = (
      toolUseId: string,
      name: string,
      status: 'pending' | 'running',
    ) => store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'stream-tool-slot',
          type: 'tool',
          toolUseId,
          name,
          state: { status, input: {} },
        },
      },
    })

    upsert('write-attempt-1', 'Write', 'pending')
    upsert('write-attempt-2', 'Write', 'pending')
    upsert('write-final', 'Write', 'pending')
    upsert('write-final', 'Write', 'running')

    const assistant = store.bootstrap(session.id).messages.at(-1)
    expect(assistant).toMatchObject({
      role: 'assistant',
      parts: [{
        id: 'stream-tool-slot',
        type: 'tool',
        toolUseId: 'write-final',
        name: 'Write',
        state: { status: 'running' },
      }],
    })
    expect(() => upsert('different-after-start', 'Edit', 'running')).toThrow(/identity cannot change/)
  })

  it('persists high-frequency deltas as chunks and compacts them once at finish', () => {
    const workspacePath = join(root, 'workspace')
    const session = store.createSession({ title: 'Test', workspacePath })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'chunked-deltas',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-private',
          type: 'tool',
          toolUseId: 'tool-private',
          name: 'Write',
          state: {
            status: 'completed',
            input: {
              file_path: join(workspacePath, 'project/pages/index.html'),
              content: '<html>private draft</html>',
              outside_path: '/outside/private.css',
            },
            output: {
              request_id: 'provider-secret',
              token: 'secret-token',
            },
          },
        },
      },
    })
    for (let index = 0; index < 200; index += 1) {
      store.recordAgentEvent(turn.id, {
        type: 'part.delta',
        data: {
          messageId: turn.assistantMessageId,
          partId: 'answer',
          field: 'text',
          delta: '0123456789',
        },
      })
    }

    const inspection = new DatabaseSync(databasePath)
    const before = inspection.prepare(`
      SELECT
        (SELECT COUNT(*) FROM message_part_chunks WHERE message_id = ?) AS chunks,
        (SELECT LENGTH(body_json) FROM messages WHERE id = ?) AS body_length
    `).get(turn.assistantMessageId, turn.assistantMessageId) as {
      chunks: number
      body_length: number
    }
    inspection.close()
    expect(before.chunks).toBe(200)
    expect(before.body_length).toBeLessThan(1_000)
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: expect.arrayContaining([
        { id: 'answer', type: 'text', text: '0123456789'.repeat(200) },
      ]),
    })

    store.finishTurn(turn.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    const compacted = new DatabaseSync(databasePath)
    const chunks = compacted.prepare(`
      SELECT COUNT(*) AS count FROM message_part_chunks WHERE message_id = ?
    `).get(turn.assistantMessageId) as { count: number }
    compacted.close()
    expect(chunks.count).toBe(0)
  })

  it('bounds queued work by count and bytes without breaking idempotent retries', () => {
    store.close()
    store = new RuntimeStore(join(root, 'bounded.sqlite'), {
      maxQueuedTurnsPerSession: 1,
      maxQueuedIntentBytes: 180,
      maxQueuedBytesPerSession: 180,
    })
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'prompt',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    })
    store.claimNextTurn(session.id)
    const first = {
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'steer' as const, text: 'First' },
    }
    store.admitTurn(first)

    expect(store.admitTurn(first).admitted).toBe(false)
    expect(() => store.admitTurn({
      sessionId: session.id,
      requestId: 'request-2',
      intent: { type: 'steer', text: 'Second' },
    })).toThrowError(RuntimeAdmissionError)
  })

  it('queries only a bounded recent task-chain window while retaining its prompt', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const prompt = store.admitTurn({
      sessionId: session.id,
      requestId: 'context-prompt',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Original request', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const promptQuestion = store.openQuestion(prompt.id, [{
      question: 'Prompt decision',
      options: [{ label: 'Keep' }],
    }], Date.now() + 60_000)
    store.answerQuestion(promptQuestion.id, [{
      itemId: promptQuestion.items[0]!.id,
      values: ['Keep'],
    }])
    store.finishTurn(prompt.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const oldSteer = store.admitTurn({
      sessionId: session.id,
      requestId: 'context-old',
      intent: { type: 'steer', text: 'Old direction' },
    }).turn
    store.claimNextTurn(session.id)
    const oldQuestion = store.openQuestion(oldSteer.id, [{
      question: 'Old decision',
      options: [{ label: 'Old' }],
    }], Date.now() + 60_000)
    store.answerQuestion(oldQuestion.id, [{
      itemId: oldQuestion.items[0]!.id,
      values: ['Old'],
    }])
    store.finishTurn(oldSteer.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const recentSteer = store.admitTurn({
      sessionId: session.id,
      requestId: 'context-recent',
      intent: { type: 'steer', text: 'Recent direction' },
    }).turn
    store.claimNextTurn(session.id)
    const recentQuestion = store.openQuestion(recentSteer.id, [{
      question: 'Recent decision',
      options: [{ label: 'Recent' }],
    }], Date.now() + 60_000)
    store.answerQuestion(recentQuestion.id, [{
      itemId: recentQuestion.items[0]!.id,
      values: ['Recent'],
    }])
    store.finishTurn(recentSteer.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const latestSteer = store.admitTurn({
      sessionId: session.id,
      requestId: 'context-latest',
      intent: { type: 'steer', text: 'Latest direction' },
    }).turn
    store.claimNextTurn(session.id)

    const context = store.agentTaskContextForTurn(latestSteer.id, 3)

    expect(context.truncated).toBe(true)
    expect(context.turns.map((turn) => turn.id)).toEqual([
      prompt.id,
      recentSteer.id,
      latestSteer.id,
    ])
    expect(context.answeredQuestions.map((question) => question.id)).toEqual([
      promptQuestion.id,
      recentQuestion.id,
    ])
  })

  it('retains the latest direction when newer recovery turns fill the context window', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const prompt = store.admitTurn({
      sessionId: session.id,
      requestId: 'recovery-context-prompt',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Original request', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(prompt.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const direction = store.admitTurn({
      sessionId: session.id,
      requestId: 'recovery-context-direction',
      intent: { type: 'steer', text: 'Keep this latest direction' },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(direction.id, failedRestartResult())

    const firstRecovery = store.admitTurn({
      sessionId: session.id,
      requestId: 'recovery-context-first',
      intent: { type: 'recover', sourceTurnId: direction.id },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(firstRecovery.id, failedRestartResult())

    const secondRecovery = store.admitTurn({
      sessionId: session.id,
      requestId: 'recovery-context-second',
      intent: { type: 'recover', sourceTurnId: firstRecovery.id },
    }).turn
    store.claimNextTurn(session.id)
    store.finishTurn(secondRecovery.id, failedRestartResult())

    const currentRecovery = store.admitTurn({
      sessionId: session.id,
      requestId: 'recovery-context-current',
      intent: { type: 'recover', sourceTurnId: secondRecovery.id },
    }).turn
    store.claimNextTurn(session.id)

    const context = store.agentTaskContextForTurn(currentRecovery.id, 3)

    expect(context.truncated).toBe(true)
    expect(context.turns.map((turn) => turn.id)).toEqual([
      prompt.id,
      direction.id,
      secondRecovery.id,
    ])
  })

  it('charges every accepted Agent event, including duplicate non-part events', () => {
    const event: AgentEvent = {
      type: 'canvas.page_generating',
      data: {
        pageId: 'project:home',
        title: 'Home',
        path: 'project/pages/home.html',
      },
    }
    const eventBytes = Buffer.byteLength(JSON.stringify(event), 'utf8')
    store.close()
    store = new RuntimeStore(join(root, 'agent-event-budget.sqlite'), {
      maxAgentEventBytesPerTurn: eventBytes * 2,
    })
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'agent-event-budget',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)

    store.recordAgentEvent(turn.id, event)
    store.recordAgentEvent(turn.id, event)
    expect(() => store.recordAgentEvent(turn.id, event)).toThrow(/event ingress limit exceeded/)

    const inspection = new DatabaseSync(join(root, 'agent-event-budget.sqlite'))
    const row = inspection.prepare(`
      SELECT agent_event_bytes FROM turns WHERE id = ?
    `).get(turn.id) as { agent_event_bytes: number }
    inspection.close()
    expect(row.agent_event_bytes).toBe(eventBytes * 2)
  })

  it('reports when an event cursor fell outside retention', () => {
    store.close()
    store = new RuntimeStore(join(root, 'retained.sqlite'), { eventRetentionCount: 2 })
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.recordAgentEvent(turn.id, {
      type: 'part.delta',
      data: {
        messageId: turn.assistantMessageId,
        partId: 'answer',
        field: 'text',
        delta: 'Done',
      },
    })

    const retained = store.eventsAfter(session.id, 0)
    const cursor = retained.at(-1)!.seq
    expect(retained.map((event) => event.seq)).toEqual([cursor - 1, cursor])
    expect(store.eventCursorStatus(session.id, 0)).toEqual({
      replayable: false,
      cursor,
      reason: 'cursor_expired',
    })
    expect(store.eventCursorStatus(session.id, cursor + 1)).toEqual({
      replayable: false,
      cursor,
      reason: 'cursor_ahead',
    })
    expect(store.eventCursorStatus(session.id, cursor - 2)).toEqual({
      replayable: true,
      cursor: cursor - 2,
    })
  })

  it('projects only allocated Frames with immutable content URLs', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'request-1',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const manifest = store.acceptCanvasGenerationIntent(turn.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    })
    const target = manifest.targets[0]!
    const event = store.recordAgentEvent(turn.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: 'agent-discovery-id',
        path: target.path,
        title: 'Home',
        revision: PROJECT_REVISION,
      },
    })

    expect(event).toMatchObject({
      type: 'canvas.frame.upsert',
      data: {
        frame: {
          frameId: target.frameId,
          snapshotRevision: PROJECT_REVISION,
          contentUrl: `/api/sessions/${session.id}/canvas/frames/${target.frameId}/snapshots/${PROJECT_REVISION}/content/pages/home.html`,
        },
      },
    })
    expect(store.bootstrap(session.id).canvasFrames).toEqual([expect.objectContaining({
      frameId: target.frameId,
      snapshotRevision: PROJECT_REVISION,
    })])
    expect(JSON.stringify(store.bootstrap(session.id))).not.toContain('<html')

    store.finishTurn(turn.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    store.admitTurn({
      sessionId: session.id,
      requestId: 'edit-home',
      intent: {
        type: 'steer',
        text: '修改选中的首页',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: target.frameId,
          snapshotRevision: PROJECT_REVISION,
        }],
      },
    })
    expect(store.bootstrap(session.id).messages).toContainEqual(expect.objectContaining({
      role: 'user',
      text: '修改选中的首页',
      canvasAttachments: [{
        kind: 'canvas_frame',
        frameId: target.frameId,
        snapshotRevision: PROJECT_REVISION,
      }],
    }))
  })

  it('rejects a partial Section attachment while any member is not done', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'section-source',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build flow', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const manifest = store.acceptCanvasGenerationIntent(turn.id, {
      references: [],
      groups: [{ key: 'flow', title: 'Core flow' }],
      outputs: [
        { key: 'home', logicalPageId: 'home', title: 'Home', groupKey: 'flow' },
        { key: 'detail', logicalPageId: 'detail', title: 'Detail', groupKey: 'flow' },
      ],
    })
    const [home, detail] = manifest.targets
    if (!home?.sectionId || !detail) throw new Error('Expected a grouped Canvas manifest')
    store.recordAgentEvent(turn.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: 'home',
        path: home.path,
        title: 'Home',
        revision: PROJECT_REVISION,
      },
    })

    expect(() => store.admitTurn({
      sessionId: session.id,
      requestId: 'partial-section',
      intent: {
        type: 'steer',
        text: 'Refine this flow',
        canvasAttachments: [{
          kind: 'canvas_section',
          sectionId: home.sectionId,
          members: [{ frameId: home.frameId, snapshotRevision: PROJECT_REVISION }],
        }],
      },
    })).toThrowError(RuntimeAdmissionError)
    expect(store.getCanvasFrame(session.id, detail.frameId)?.status).toBe('generating')
  })

  it('settles allocated Frames from the durable turn result', () => {
    const failedSession = store.createSession({
      title: 'Failed',
      workspacePath: join(root, 'failed-workspace'),
    })
    const failedTurn = store.admitTurn({
      sessionId: failedSession.id,
      requestId: 'failed-turn',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(failedSession.id)
    const failedManifest = store.acceptCanvasGenerationIntent(failedTurn.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    })
    const failedCursor = store.bootstrap(failedSession.id).cursor
    store.finishTurn(failedTurn.id, {
      state: 'failed',
      recoveryMode: 'restart_with_context',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed', detail: 'HTTP 503' },
    })

    expect(store.bootstrap(failedSession.id).canvasFrames).toEqual([
      expect.objectContaining({
        frameId: failedManifest.targets[0]!.frameId,
        status: 'error',
        error: 'Provider failed',
      }),
    ])
    expect(store.eventsAfter(failedSession.id, failedCursor)).toContainEqual(
      expect.objectContaining({
        type: 'canvas.frame.upsert',
        data: { frame: expect.objectContaining({ status: 'error' }) },
      }),
    )
    expect(store.canvasGenerationForTurn(failedTurn.id)?.state).toBe('failed')

    const stoppedSession = store.createSession({
      title: 'Stopped',
      workspacePath: join(root, 'stopped-workspace'),
    })
    const stoppedTurn = store.admitTurn({
      sessionId: stoppedSession.id,
      requestId: 'stopped-turn',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(stoppedSession.id)
    const stoppedManifest = store.acceptCanvasGenerationIntent(stoppedTurn.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    })
    store.finishTurn(stoppedTurn.id, {
      state: 'cancelled',
      recoveryMode: 'none',
      resultReason: 'user_stop',
    })

    const [incompleteFrame] = store.bootstrap(stoppedSession.id).canvasFrames
    expect(incompleteFrame).toMatchObject({
      frameId: stoppedManifest.targets[0]!.frameId,
      status: 'incomplete',
    })
    expect(incompleteFrame).not.toHaveProperty('error')
  })

  it('keeps Agent diagnostics out of browser projections and replay events', () => {
    const workspacePath = join(root, 'diagnostic-workspace')
    const session = store.createSession({ title: 'Test', workspacePath })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'diagnostic-boundary',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-private',
          type: 'tool',
          toolUseId: 'tool-private',
          name: 'Write',
          state: {
            status: 'completed',
            input: {
              file_path: join(workspacePath, 'project/pages/index.html'),
              content: '<html>private draft</html>',
              outside_path: '/outside/private.css',
            },
            output: {
              request_id: 'provider-secret',
              token: 'secret-token',
            },
          },
        },
      },
    })
    store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'tool-failed',
          type: 'tool',
          toolUseId: 'tool-use-private',
          name: 'Read',
          state: {
            status: 'error',
            input: { file_path: '/outside/private.css' },
            error: `Read ${workspacePath}/secret.txt failed: Authorization secret-token`,
          },
        },
      },
    })
    store.recordAgentEvent(turn.id, {
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: 'AGENT_TOOL_LOOP',
          message: '同一工具操作连续失败，本轮已停止',
          detail: 'Read /outside/private.css failed 5 times',
          output: { privatePath: '/outside/private.css' },
        },
      },
    } as never)
    store.recordAgentEvent(turn.id, {
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: 'tool-use-private',
        error: {
          v: 1,
          code: 'TOOL_EXECUTION_FAILED',
          message: messageForToolErrorCode('TOOL_EXECUTION_FAILED'),
          attempt: 2,
          detail: 'Authorization: secret-token',
          output: { token: 'secret-token' },
        },
      },
    } as never)
    store.finishTurn(turn.id, {
      state: 'failed',
      recoveryMode: 'requires_user_input',
      resultReason: 'tool_loop',
      failure: {
        kind: 'tool_loop',
        message: '同一工具操作连续失败，本轮已停止',
        detail: 'Read /outside/private.css failed 5 times',
      },
    })

    const bootstrap = store.bootstrap(session.id)
    const serializedBootstrap = JSON.stringify(bootstrap)
    expect(serializedBootstrap).not.toContain(workspacePath)
    expect(serializedBootstrap).not.toContain('private draft')
    expect(serializedBootstrap).not.toContain('provider-secret')
    expect(serializedBootstrap).not.toContain('secret-token')
    expect(bootstrap.messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: expect.arrayContaining([
        expect.objectContaining({
          id: 'tool-private',
          state: expect.objectContaining({
            status: 'completed',
            input: { file_path: '/workspace/project/pages/index.html' },
          }),
        }),
        expect.objectContaining({
          id: 'tool-failed',
          state: expect.objectContaining({
            status: 'error',
            input: {},
            code: 'TOOL_EXECUTION_FAILED',
            error: messageForToolErrorCode('TOOL_EXECUTION_FAILED'),
            attempt: 2,
          }),
        }),
      ]),
    })
    expect(bootstrap.session.lastResult).toMatchObject({
      outcome: 'error',
      reason: 'tool_loop',
      message: '同一工具操作连续失败，本轮已停止',
    })
    expect(bootstrap.turns[0]?.failure).toEqual({
      kind: 'tool_loop',
      message: '同一工具操作连续失败，本轮已停止',
    })
    expect(JSON.stringify(bootstrap)).not.toContain('/outside/private.css')
    expect(JSON.stringify(store.eventsAfter(session.id, 0))).not.toContain('/outside/private.css')
    expect(JSON.stringify(store.eventsAfter(session.id, 0))).not.toContain('privatePath')
    expect(JSON.stringify(store.eventsAfter(session.id, 0))).not.toContain('secret-token')
    expect(JSON.stringify(store.eventsAfter(session.id, 0))).not.toContain('provider-secret')
    expect(store.eventsAfter(session.id, 0)).toContainEqual(expect.objectContaining({
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: 'tool-use-private',
        error: {
          v: 1,
          code: 'TOOL_EXECUTION_FAILED',
          message: messageForToolErrorCode('TOOL_EXECUTION_FAILED'),
          attempt: 2,
        },
      },
    }))
  })

  it('does not create a Frame from unallocated Agent discovery', () => {
    const session = store.createSession({ title: 'Test', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'unallocated-discovery',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    const cursor = store.bootstrap(session.id).cursor

    const projected = store.recordAgentEvent(turn.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: 'project:page-index',
        path: 'project/pages/index.html',
        title: 'Home',
        revision: PROJECT_REVISION,
      },
    })

    expect(projected).toBeUndefined()
    expect(store.bootstrap(session.id).canvasFrames).toEqual([])
    expect(store.eventsAfter(session.id, cursor)).toEqual([])
  })

  it('persists bounded run diagnostics without exposing them to browser projections', () => {
    const session = store.createSession({ title: 'Diagnostics', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'diagnostics',
      intent: { type: 'prompt', task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' } },
    }).turn
    store.claimNextTurn(session.id)
    store.setTurnTraceContext(turn.id, 'a'.repeat(32), 'b'.repeat(16))
    const cursor = store.bootstrap(session.id).cursor

    expect(store.recordAgentEvent(turn.id, {
      type: 'run.diagnostic',
      data: {
        source: 'cli',
        kind: 'exit',
        severity: 'error',
        occurredAt: 500,
        message: 'provider timeout',
        exitCode: 7,
      },
    })).toBeUndefined()

    expect(store.diagnosticsForTurn(turn.id)).toEqual([expect.objectContaining({
      sessionId: session.id,
      turnId: turn.id,
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      diagnostic: expect.objectContaining({
        kind: 'exit',
        message: 'provider timeout',
        exitCode: 7,
      }),
    })])
    expect(JSON.stringify(store.bootstrap(session.id))).not.toContain('provider timeout')
    expect(store.eventsAfter(session.id, cursor)).toEqual([])
  })
})

function failedRestartResult() {
  return {
    state: 'failed' as const,
    recoveryMode: 'restart_with_context' as const,
    resultReason: 'agent_error' as const,
    failure: { kind: 'agent_error' as const, message: 'Retryable failure' },
  }
}
