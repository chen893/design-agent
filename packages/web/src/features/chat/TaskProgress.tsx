import { useMemo, useState } from 'react'
import { ListTodo, CheckCircle2, Circle, Loader2 } from 'lucide-react'
import type { Part } from '../../types'

export type DerivedTask = {
  id: string
  subject: string
  description?: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
}

function parseTaskIdFromResult(result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined
  const m = result.match(/Task\s*#(\d+)/i) || result.match(/#(\d+)/)
  return m?.[1]
}

function normalizeTaskStatus(raw: unknown): DerivedTask['status'] | undefined {
  const st = String(raw || '')
  if (st === 'completed' || st === 'in_progress' || st === 'pending') return st
  if (st === 'deleted' || st === 'cancelled') return 'cancelled'
  return undefined
}

/** Build a live task checklist from TaskCreate / TaskUpdate / TodoWrite tool parts */
export function deriveTasksFromParts(parts: Part[]): DerivedTask[] {
  const tasks: DerivedTask[] = []
  let autoId = 1

  for (const part of parts) {
    if (part.type !== 'tool') continue
    const name = part.name
    const input = (part.state.input || {}) as Record<string, unknown>

    if (name === 'TaskCreate') {
      const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
      if (!subject) continue
      const output = part.state.status === 'completed' ? part.state.output : undefined
      const fromResult = parseTaskIdFromResult(output)
      const id = fromResult || String(autoId)
      const n = Number(id)
      if (Number.isFinite(n) && n >= autoId) autoId = n + 1
      else autoId += 1
      tasks.push({
        id,
        subject,
        description: typeof input.description === 'string' ? input.description : undefined,
        status: 'pending',
      })
      continue
    }

    if (name === 'TaskUpdate') {
      const taskId = input.taskId != null ? String(input.taskId) : ''
      const status = normalizeTaskStatus(input.status)
      if (!taskId) continue
      const target = tasks.find((t) => t.id === taskId)
      if (!target) continue
      if (status) target.status = status
      if (typeof input.subject === 'string' && input.subject.trim()) {
        target.subject = input.subject.trim()
      }
      if (typeof input.description === 'string') {
        target.description = input.description
      }
      continue
    }

    if (name === 'TodoWrite' && Array.isArray(input.todos)) {
      // Replace snapshot when TodoWrite is used
      tasks.length = 0
      autoId = 1
      for (const raw of input.todos) {
        if (!raw || typeof raw !== 'object') continue
        const todo = raw as Record<string, unknown>
        const subject = String(todo.content || todo.subject || '').trim()
        if (!subject) continue
        const st = normalizeTaskStatus(todo.status) || 'pending'
        tasks.push({
          id: String(autoId++),
          subject,
          status: st,
        })
      }
    }
  }

  return tasks.filter((t) => t.status !== 'cancelled')
}

export function taskProgressSummary(tasks: DerivedTask[]): { done: number; total: number; active?: string } {
  const total = tasks.length
  const done = tasks.filter((t) => t.status === 'completed').length
  const active = tasks.find((t) => t.status === 'in_progress')?.subject
  return { done, total, active }
}

/** Top-right affordance (header or message): hover shows task checklist */
export function TaskProgressAffordance({ tasks }: { tasks: DerivedTask[] }) {
  const [open, setOpen] = useState(false)
  const { done, total, active } = useMemo(() => taskProgressSummary(tasks), [tasks])
  if (total === 0) return null

  const pct = Math.round((done / total) * 100)

  return (
    <div
      className="relative z-10"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false)
      }}
    >
      <button
        type="button"
        className="flex items-center gap-1 rounded-md border border-[var(--color-border-base)]/70 bg-[var(--color-bg-base)]/90 px-1.5 py-1 text-[11px] text-[var(--color-text-muted)] shadow-[var(--elevation-raised)] backdrop-blur-sm hover:border-[var(--color-text-accent)]/40 hover:text-[var(--color-text-base)]"
        aria-label={`任务进度 ${done}/${total}`}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <ListTodo size={13} aria-hidden="true" />
        <span className="tabular-nums">{done}/{total}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="任务清单"
          className="absolute top-full right-0 mt-1.5 w-72 overflow-hidden rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--color-border-base)]/60 px-3 py-2">
            <span className="text-[12px] font-medium text-[var(--color-text-base)]">任务清单</span>
            <span className="text-[11px] tabular-nums text-[var(--color-text-faint)]">{pct}%</span>
          </div>
          <div className="h-1 bg-[var(--color-bg-layer-1)]">
            <div
              className="h-full bg-[var(--color-text-accent)] transition-[width] duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          {active && (
            <div className="border-b border-[var(--color-border-base)]/40 px-3 py-1.5 text-[11px] text-[var(--color-text-muted)]">
              进行中：{active}
            </div>
          )}
          <ul className="max-h-64 space-y-0.5 overflow-y-auto scrollbar-none p-2">
            {tasks.map((t) => (
              <li key={t.id} className="flex items-start gap-2 rounded-md px-1.5 py-1.5">
                <TaskStatusIcon status={t.status} />
                <div className="min-w-0 flex-1">
                  <div className={`text-[12px] leading-snug ${t.status === 'completed' ? 'text-[var(--color-text-faint)] line-through' : 'text-[var(--color-text-base)]'}`}>
                    {t.subject}
                  </div>
                  {t.description && (
                    <div className="mt-0.5 line-clamp-2 text-[11px] text-[var(--color-text-faint)]">{t.description}</div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function TaskStatusIcon({ status }: { status: DerivedTask['status'] }) {
  if (status === 'completed') {
    return <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-[var(--color-state-success-fg)]" aria-hidden="true" />
  }
  if (status === 'in_progress') {
    return <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin text-[var(--color-text-accent)]" aria-hidden="true" />
  }
  return <Circle size={14} className="mt-0.5 shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
}

/** Compact inline strip shown in the message body (optional summary under timeline) */
export function TaskProgressStrip({ tasks }: { tasks: DerivedTask[] }) {
  const { done, total, active } = taskProgressSummary(tasks)
  if (total === 0) return null
  return (
    <div
      data-component="task-progress-strip"
      className="mb-2 flex items-center gap-2 rounded-md border border-[var(--color-border-base)]/50 bg-[var(--color-bg-layer-1)]/40 px-2.5 py-1.5 text-[11px] text-[var(--color-text-muted)]"
    >
      <ListTodo size={12} className="shrink-0" aria-hidden="true" />
      <span className="tabular-nums font-medium text-[var(--color-text-base)]">{done}/{total}</span>
      <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-layer-2)]">
        <span
          className="block h-full rounded-full bg-[var(--color-text-accent)]"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
      {active ? (
        <span className="max-w-[40%] truncate text-[var(--color-text-faint)]">{active}</span>
      ) : done === total ? (
        <span className="text-[var(--color-state-success-fg)]">已完成</span>
      ) : null}
    </div>
  )
}
