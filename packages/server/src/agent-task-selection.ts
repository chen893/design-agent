import type { TaskSpec } from '@design-agent/shared'

export type AgentTaskSelection =
  | {
      taskKind: 'design'
      skillId: string
      designLibraryId?: string
    }
  | { taskKind: 'skill_authoring' }

export function agentTaskSelectionFor(task: TaskSpec): AgentTaskSelection {
  if (task.kind === 'skill_authoring') return { taskKind: task.kind }
  return {
    taskKind: task.kind,
    skillId: task.skillId,
    ...(task.designLibraryId ? { designLibraryId: task.designLibraryId } : {}),
  }
}

/** Provider conversations may continue while design guidance changes. */
export function sameAgentTaskKind(
  left: AgentTaskSelection,
  right: AgentTaskSelection,
): boolean {
  return left.taskKind === right.taskKind
}
