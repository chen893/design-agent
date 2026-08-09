import type { TurnState } from '@design-agent/shared'
import { resolveAgentTaskSelection } from './agent-task.js'
import type { RuntimeSessionRecord, RuntimeTurn } from './runtime-records.js'

export interface DesignSkillReferenceStore {
  listSessionRecords(): RuntimeSessionRecord[]
  turnsForSession(sessionId: string): RuntimeTurn[]
}

export type DesignSkillReference =
  | {
      kind: 'session_selection'
      sessionId: string
    }
  | {
      kind: 'turn_task'
      sessionId: string
      turnId: string
      state: TurnState
    }

/** Resolve references with the same prompt-chain semantics used to start an Agent turn. */
export function findDesignSkillReferences(
  store: DesignSkillReferenceStore,
  skillId: string,
): DesignSkillReference[] {
  const references: DesignSkillReference[] = []
  for (const session of store.listSessionRecords()) {
    if (session.designSkillId === skillId) {
      references.push({ kind: 'session_selection', sessionId: session.id })
    }

    const turns = store.turnsForSession(session.id)
    for (const turn of turns) {
      if (turn.completedAt !== undefined) continue
      const task = resolveAgentTaskSelection(turn, turns)
      if (task.taskKind === 'design' && task.skillId === skillId) {
        references.push({
          kind: 'turn_task',
          sessionId: session.id,
          turnId: turn.id,
          state: turn.state,
        })
      }
    }
  }
  return references
}
