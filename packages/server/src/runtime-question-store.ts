import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  ActiveRunStatusSchema,
  AskUserQuestionItemsSchema,
  type AskUserQuestionItem,
  type PendingQuestion,
  type QuestionAnswer,
  type SSEEvent,
} from '@design-agent/shared'
import type {
  RuntimeAnsweredQuestion,
  RuntimeStopReason,
  RuntimeTurn,
} from './runtime-records.js'
import {
  toPendingQuestion,
  toRuntimeAnsweredQuestion,
} from './runtime-store-projection.js'
import { validateQuestionAnswers } from './runtime-store-policy.js'
import type { QuestionRow, TurnRow } from './runtime-store-rows.js'

export type QuestionStoppingCloseReason = 'cancelled' | 'timeout' | 'superseded'

const QUESTION_STOP_REASONS: Record<QuestionStoppingCloseReason, RuntimeStopReason> = {
  cancelled: 'user',
  timeout: 'question_timeout',
  superseded: 'superseded',
}

interface RuntimeQuestionStoreDependencies {
  database: DatabaseSync
  transaction: <T>(operation: () => T) => T
  requireTurn: (turnId: string) => RuntimeTurn
  requireSession: (sessionId: string) => unknown
  appendEvent: (sessionId: string, turnId: string, event: SSEEvent) => unknown
}

export class RuntimeQuestionStore {
  constructor(private readonly dependencies: RuntimeQuestionStoreDependencies) {}

  openQuestion(
    turnId: string,
    items: AskUserQuestionItem[],
    expiresAt: number,
  ): PendingQuestion {
    return this.dependencies.transaction(() => {
      const turn = this.dependencies.requireTurn(turnId)
      if (turn.state !== 'starting' && turn.state !== 'running') {
        throw new Error(`Turn no longer accepts questions: ${turnId}`)
      }
      this.closePendingQuestion(turnId, 'superseded')
      const validatedItems = AskUserQuestionItemsSchema.parse(items)
      const question: PendingQuestion = {
        id: randomUUID(),
        sessionId: turn.sessionId,
        turnId,
        items: validatedItems.map((item) => ({ ...item, id: randomUUID() })),
        expiresAt,
      }
      this.dependencies.database.prepare(`
        INSERT INTO questions (
          id, session_id, turn_id, items_json, status, expires_at, created_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `).run(
        question.id,
        question.sessionId,
        question.turnId,
        JSON.stringify(question.items),
        question.expiresAt,
        Date.now(),
      )
      const waiting = this.dependencies.database.prepare(`
        UPDATE turns SET state = 'waiting_for_user'
        WHERE id = ? AND state IN ('starting', 'running')
      `).run(turnId)
      if (Number(waiting.changes) !== 1) {
        throw new Error(`Turn could not enter waiting_for_user: ${turnId}`)
      }
      this.setQuestionRunStatus(turn, 'waiting_for_user')
      this.dependencies.appendEvent(turn.sessionId, turnId, {
        type: 'ask_user_question',
        data: {
          questionId: question.id,
          questions: question.items,
          expiresAt,
        },
      })
      return question
    })
  }

  answerQuestion(
    questionId: string,
    answers: QuestionAnswer[],
  ): { question: PendingQuestion; sdkAnswers: string[] } | undefined {
    return this.dependencies.transaction(() => {
      const row = this.dependencies.database.prepare(`
        SELECT * FROM questions
        WHERE id = ? AND status = 'pending'
      `).get(questionId) as QuestionRow | undefined
      if (!row) return undefined
      const now = Date.now()
      if (row.expires_at <= now) {
        const expired = this.dependencies.database.prepare(`
          UPDATE questions SET status = 'closed', closed_at = ?
          WHERE id = ? AND status = 'pending'
        `).run(now, questionId)
        if (Number(expired.changes) === 1) {
          this.stopTurnAfterQuestion(row.turn_id, 'question_timeout')
          this.dependencies.appendEvent(row.session_id, row.turn_id, {
            type: 'ask_user_question.closed',
            data: { questionId, reason: 'timeout' },
          })
        }
        return undefined
      }

      const question = toPendingQuestion(row)
      const orderedAnswers = validateQuestionAnswers(answers, question.items)
      if (!orderedAnswers) return undefined

      const changed = this.dependencies.database.prepare(`
        UPDATE questions
        SET status = 'answered', answers_json = ?, closed_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(JSON.stringify(answers), now, questionId)
      if (Number(changed.changes) !== 1) return undefined
      const resumed = this.dependencies.database.prepare(`
        UPDATE turns SET state = 'running'
        WHERE id = ? AND state = 'waiting_for_user'
      `).run(row.turn_id)
      if (Number(resumed.changes) !== 1) {
        throw new Error(`Question turn is no longer waiting for an answer: ${row.turn_id}`)
      }
      this.setQuestionRunStatus(this.dependencies.requireTurn(row.turn_id), 'requesting')
      this.dependencies.appendEvent(row.session_id, row.turn_id, {
        type: 'ask_user_question.closed',
        data: { questionId, reason: 'answered' },
      })
      return {
        question,
        sdkAnswers: orderedAnswers.map((values) => values.join(', ')),
      }
    })
  }

  pendingQuestion(sessionId: string): PendingQuestion | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT * FROM questions
      WHERE session_id = ? AND status = 'pending' AND expires_at > ?
      ORDER BY rowid DESC LIMIT 1
    `).get(sessionId, Date.now()) as QuestionRow | undefined
    return row ? toPendingQuestion(row) : undefined
  }

  getQuestion(questionId: string): PendingQuestion | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT * FROM questions WHERE id = ? AND status = 'pending' AND expires_at > ?
    `).get(questionId, Date.now()) as QuestionRow | undefined
    return row ? toPendingQuestion(row) : undefined
  }

  closeQuestion(questionId: string, reason: QuestionStoppingCloseReason): boolean {
    return this.dependencies.transaction(() => {
      const row = this.dependencies.database.prepare(`
        SELECT * FROM questions WHERE id = ? AND status = 'pending'
      `).get(questionId) as QuestionRow | undefined
      if (!row) return false
      const changed = this.dependencies.database.prepare(`
        UPDATE questions SET status = 'closed', closed_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(Date.now(), questionId)
      if (Number(changed.changes) !== 1) return false
      this.stopTurnAfterQuestion(row.turn_id, QUESTION_STOP_REASONS[reason])
      this.dependencies.appendEvent(row.session_id, row.turn_id, {
        type: 'ask_user_question.closed',
        data: { questionId, reason },
      })
      return true
    })
  }

  answeredQuestionsForSession(sessionId: string): RuntimeAnsweredQuestion[] {
    this.dependencies.requireSession(sessionId)
    const rows = this.dependencies.database.prepare(`
      SELECT * FROM questions
      WHERE session_id = ? AND status = 'answered' AND answers_json IS NOT NULL
      ORDER BY rowid
    `).all(sessionId) as QuestionRow[]
    return rows.map((row) => toRuntimeAnsweredQuestion(row))
  }

  answeredQuestionsForTurn(turnId: string): RuntimeAnsweredQuestion[] {
    this.dependencies.requireTurn(turnId)
    const rows = this.dependencies.database.prepare(`
      SELECT * FROM questions
      WHERE turn_id = ? AND status = 'answered' AND answers_json IS NOT NULL
      ORDER BY rowid
    `).all(turnId) as QuestionRow[]
    return rows.map((row) => toRuntimeAnsweredQuestion(row))
  }

  closePendingQuestion(
    turnId: string,
    reason: Extract<SSEEvent, { type: 'ask_user_question.closed' }>['data']['reason'],
  ): void {
    const row = this.dependencies.database.prepare(`
      SELECT * FROM questions WHERE turn_id = ? AND status = 'pending' LIMIT 1
    `).get(turnId) as QuestionRow | undefined
    if (!row) return
    this.dependencies.database.prepare(`
      UPDATE questions SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'pending'
    `).run(Date.now(), row.id)
    this.dependencies.appendEvent(row.session_id, turnId, {
      type: 'ask_user_question.closed',
      data: { questionId: row.id, reason },
    })
  }

  private stopTurnAfterQuestion(turnId: string, reason: RuntimeStopReason): void {
    this.dependencies.database.prepare(`
      UPDATE turns
      SET state = 'stopping', stop_reason = COALESCE(stop_reason, ?)
      WHERE id = ? AND state IN ('waiting_for_user', 'stopping')
    `).run(reason, turnId)
  }

  private setQuestionRunStatus(
    turn: RuntimeTurn,
    phase: 'waiting_for_user' | 'requesting',
  ): void {
    const now = Date.now()
    const row = this.dependencies.database.prepare(`
      SELECT run_status_json FROM turns WHERE id = ?
    `).get(turn.id) as Pick<TurnRow, 'run_status_json'>
    const previous = row.run_status_json
      ? ActiveRunStatusSchema.parse(JSON.parse(row.run_status_json)).status
      : undefined
    const status = {
      phase,
      health: 'healthy' as const,
      lastTransportAt: phase === 'requesting' ? now : (previous?.lastTransportAt ?? now),
      lastProgressAt: phase === 'requesting' ? now : (previous?.lastProgressAt ?? now),
    }
    const snapshot = ActiveRunStatusSchema.parse({
      turnId: turn.id,
      updatedAt: now,
      status,
    })
    this.dependencies.database.prepare(`
      UPDATE turns SET run_status_json = ? WHERE id = ?
    `).run(JSON.stringify(snapshot), turn.id)
    this.dependencies.appendEvent(turn.sessionId, turn.id, { type: 'run.status', data: status })
  }
}
