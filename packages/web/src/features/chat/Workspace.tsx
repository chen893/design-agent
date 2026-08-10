import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react'
import { Send, Loader2, Square, X, Monitor, Layers, Sparkles } from 'lucide-react'
import type {
  CanvasFrame,
  CanvasSection,
  ChatSession,
  DesignLibrary,
  DesignSkillInfo,
  Message,
  PendingQuestion,
  QuestionAnswer,
  ActiveRunStatus,
} from '../../types'
import { ComposerEditor, clearComposer, serializeComposer } from './ComposerEditor'
import { SessionStatusBanner } from './SessionStatusBanner'
import { BrandMark } from '../../shared/ui/BrandMark'
import { RunStatusBar } from './RunStatusBar'
import type { RuntimeConnection } from './run-status-presentation'
import { ChatContent } from './chat-content.js'
import { DesignSkillChip, ResourcePackPicker } from './composer-resource-pickers.js'
import { QuestionsPanel } from './questions-panel.js'
import {
  areAllQuestionsAnswered,
  CUSTOM_OPTION,
  normalizeQuestionAnswers,
} from './question-answer.js'

export type CanvasSelectionItem = {
  kind: 'frame' | 'section'
  id: string
  title: string
}

interface Props {
  session: ChatSession | null
  messages: Message[]
  messagesLoading?: boolean
  pendingQuestion: PendingQuestion | null
  libraries: DesignLibrary[]
  selectedLibrary?: string
  onSelectLibrary: (id: string | undefined) => void
  designSkills?: DesignSkillInfo[]
  selectedDesignSkill?: string
  onSelectDesignSkill?: (id: string | undefined) => void
  /** 预填「创建自定义 Skill」草稿 */
  onCreateDesignSkill?: () => void
  onSend: (
    text: string,
    resourcePack?: string,
    taskKind?: 'skill_authoring',
  ) => void | Promise<void>
  onRecover: () => void | Promise<void>
  onStop: () => void
  onAnswer: (answers: QuestionAnswer[]) => Promise<void> | void
  onCancelQuestion: () => Promise<void> | void
  sending: boolean
  stopping?: boolean
  runStatus?: ActiveRunStatus | null
  runtimeConnection?: RuntimeConnection
  canvasFrames?: CanvasFrame[]
  canvasSections?: CanvasSection[]
  canvasSelection?: readonly CanvasSelectionItem[]
  onRemoveCanvasSelection?: (selection: CanvasSelectionItem) => void
  pendingDraftText?: string | null
  onPendingDraftConsumed?: () => void
  taskKind?: 'skill_authoring' | null
  onTaskKindConsumed?: () => void
}

export function Workspace({
  session, messages, messagesLoading = false, pendingQuestion,
  libraries, selectedLibrary, onSelectLibrary,
  designSkills = [], selectedDesignSkill, onSelectDesignSkill, onCreateDesignSkill,
  onSend, onRecover, onStop, onAnswer, onCancelQuestion, sending, stopping,
  runStatus = null, runtimeConnection = 'connected',
  canvasFrames = [], canvasSections = [], canvasSelection = [], onRemoveCanvasSelection,
  pendingDraftText, onPendingDraftConsumed,
  taskKind, onTaskKindConsumed,
}: Props) {
  const [composerEmpty, setComposerEmpty] = useState(true)
  const [questionAnswers, setQuestionAnswers] = useState<string[][]>([])
  const [customTexts, setCustomTexts] = useState<string[]>([])
  const [answering, setAnswering] = useState(false)
  const [showPacks, setShowPacks] = useState(false)
  const [bannerDismissedKey, setBannerDismissedKey] = useState<string | null>(null)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const taskKindSessionRef = useRef(session?.id)

  const bannerKey = session
    ? `${session.id}:${session.lastResult?.reason ?? ''}:${session.lastResult?.completedAt ?? 0}`
    : null
  const showStatusBanner = Boolean(bannerKey && bannerKey !== bannerDismissedKey)

  useEffect(() => {
    if (pendingQuestion) {
      setQuestionAnswers(pendingQuestion.items.map(() => []))
      setCustomTexts(pendingQuestion.items.map(() => ''))
      setAnswering(false)
    }
  }, [pendingQuestion])

  useEffect(() => {
    if (taskKindSessionRef.current === session?.id) return
    taskKindSessionRef.current = session?.id
    onTaskKindConsumed?.()
  }, [session?.id, onTaskKindConsumed])

  async function handleSubmit() {
    const el = editorRef.current
    if (!el || sending) return
    const text = serializeComposer(el)
    if (!text) return
    try {
      await onSend(text, selectedLibrary, taskKind ?? undefined)
      clearComposer(el)
      setComposerEmpty(true)
      onTaskKindConsumed?.()
    } catch {
      // 发送失败保留输入
    }
  }

  async function handleRetry() {
    if (!session || sending) return
    setBannerDismissedKey(bannerKey)
    try {
      await onRecover()
    } catch {
      setBannerDismissedKey(null)
    }
  }

  async function handleSubmitAnswers() {
    if (!pendingQuestion || answering) return
    const answers = normalizeQuestionAnswers(
      pendingQuestion.items,
      questionAnswers,
      customTexts,
    )
    if (answers.some(answer => answer.values.length === 0)) return
    setAnswering(true)
    try {
      await onAnswer(answers)
      setQuestionAnswers([])
      setCustomTexts([])
    } catch {
      setAnswering(false)
    }
  }

  async function handleCancelAnswers() {
    if (!pendingQuestion || answering) return
    setAnswering(true)
    try {
      await onCancelQuestion()
      setQuestionAnswers([])
      setCustomTexts([])
    } catch {
      setAnswering(false)
    }
  }

  function selectAnswer(questionIndex: number, label: string, multiSelect: boolean) {
    setQuestionAnswers(prev => {
      const next = [...prev]
      const current = next[questionIndex] || []
      if (multiSelect) {
        next[questionIndex] = current.includes(label)
          ? current.filter(a => a !== label)
          : [...current, label]
      } else {
        next[questionIndex] = [label]
      }
      return next
    })
    // 选预设选项时清空「其他」草稿（单选）
    if (!multiSelect && label !== CUSTOM_OPTION) {
      setCustomTexts(prev => {
        const next = [...prev]
        next[questionIndex] = ''
        return next
      })
    }
  }

  function setCustomText(questionIndex: number, text: string) {
    setCustomTexts(prev => {
      const next = [...prev]
      next[questionIndex] = text
      return next
    })
    const multi = pendingQuestion?.items[questionIndex]?.multiSelect ?? false
    setQuestionAnswers(prev => {
      const next = [...prev]
      const current = next[questionIndex] || []
      if (text.trim()) {
        if (multi) {
          next[questionIndex] = current.includes(CUSTOM_OPTION) ? current : [...current, CUSTOM_OPTION]
        } else {
          next[questionIndex] = [CUSTOM_OPTION]
        }
      } else {
        next[questionIndex] = current.filter(a => a !== CUSTOM_OPTION)
      }
      return next
    })
  }

  const isRunning = session?.activity === 'running'
  const isWelcome = messages.length === 0 && !pendingQuestion && !messagesLoading
  const canvasTitleById = useMemo(() => new Map([
    ...canvasFrames.map((frame) => [frame.frameId, frame.title] as const),
    ...canvasSections.map((section) => [section.sectionId, section.title] as const),
  ]), [canvasFrames, canvasSections])
  const allQuestionsAnswered = pendingQuestion
    ? areAllQuestionsAnswered(pendingQuestion.items, questionAnswers, customTexts)
    : false

  const canSend = !composerEmpty && !sending

  const queuedFollowUps = useMemo(
    () => messages.filter((m): m is Extract<Message, { role: 'user' }> =>
      m.role === 'user' && m.delivery === 'queued'),
    [messages],
  )
  const timelineMessages = useMemo(
    () => messages.filter(m => !(m.role === 'user' && m.delivery === 'queued')),
    [messages],
  )

  const composerBox = (
    <div
      data-component="composer-shell"
      className="overflow-visible"
    >
      {canvasSelection.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-3 pt-3" aria-label="已选择的画布上下文">
          {canvasSelection.map((selection) => (
            <span key={`${selection.kind}:${selection.id}`} className="flex h-7 max-w-full items-center gap-1.5 border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] px-2 text-[11px] text-[var(--color-text-muted)]">
              {selection.kind === 'section' ? <Layers size={12} /> : <Monitor size={12} />}
              <span className="max-w-48 truncate">{selection.title}</span>
              {onRemoveCanvasSelection ? (
                <button type="button" onClick={() => onRemoveCanvasSelection(selection)} className="flex h-5 w-5 items-center justify-center text-[var(--color-text-faint)] hover:text-[var(--color-text-base)]" title={`移除 ${selection.title}`} aria-label={`移除 ${selection.title}`}>
                  <X size={11} />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
      <ComposerEditor
        editorRef={editorRef}
        pendingDraftText={pendingDraftText}
        onPendingDraftConsumed={onPendingDraftConsumed}
        disabled={sending && !isRunning}
        placeholder={
          isWelcome
            ? '描述你想设计的页面…'
            : isRunning
              ? '继续输入，将排队发送…'
              : '描述你要设计的页面，例如：设计一个 SaaS 产品着陆页…'
        }
        onEmptyChange={(empty) => {
          setComposerEmpty(empty)
          if (empty && taskKind) onTaskKindConsumed?.()
        }}
        onSubmit={handleSubmit}
      />
      <div className="flex items-center justify-between px-3 pb-3">
        <div className="flex items-center gap-1">
          <ResourcePackPicker
            libraries={libraries}
            selectedLibrary={selectedLibrary}
            open={showPacks}
            onToggle={() => setShowPacks(v => !v)}
            onSelect={(id) => { onSelectLibrary(id); setShowPacks(false) }}
          />
          {designSkills.length > 0 && onSelectDesignSkill && (
            <DesignSkillChip
              skills={designSkills}
              selectedId={selectedDesignSkill}
              onSelect={onSelectDesignSkill}
              onCreate={onCreateDesignSkill}
            />
          )}
          <div className="hidden items-center gap-1.5 text-[11px] text-[var(--color-text-faint)] sm:flex">
            <kbd data-slot="ask-kbd">↵</kbd>
            <span>{isRunning ? '排队' : '发送'}</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {isRunning && (
            <button
              onClick={onStop}
              disabled={stopping}
              className="flex h-9 items-center gap-1.5 rounded-[var(--radius-xl)] bg-[var(--color-bg-layer-2)] px-3 text-[12px] font-medium text-[var(--color-text-base)] transition-[background,box-shadow] duration-200 ease-out hover:bg-[var(--color-bg-layer-3)] disabled:opacity-50"
              title="停止执行"
              aria-label="停止执行"
            >
              {stopping
                ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                : <Square size={11} className="fill-current" aria-hidden="true" />}
              停止
            </button>
          )}
          <button
            onClick={handleSubmit}
            disabled={!canSend}
            data-component="composer-send"
            title={isRunning ? '加入排队' : '发送'}
            aria-label={isRunning ? '加入排队' : '发送消息'}
          >
            {sending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <main data-component="panel" className="flex h-full w-full flex-col overflow-hidden bg-[var(--color-bg-base)]">
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {isRunning && <div className="agent-progress-bar" aria-hidden="true" />}
        {isRunning || runtimeConnection !== 'connected' ? (
          <RunStatusBar runStatus={runStatus} runtimeConnection={runtimeConnection} />
        ) : null}

        {showStatusBanner ? (
          <SessionStatusBanner
            session={session}
            onDismiss={() => setBannerDismissedKey(bannerKey)}
            onRetry={() => { void handleRetry() }}
          />
        ) : null}

        {isWelcome ? (
          <WelcomeState
            composer={composerBox}
            onPick={(text) => {
              void Promise.resolve(onSend(text, selectedLibrary)).catch(() => {})
            }}
            disabled={sending || isRunning}
          />
        ) : (
          <>
            {messagesLoading && timelineMessages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--color-text-faint)]">
                加载消息…
              </div>
            ) : (
              <ChatContent
                messages={timelineMessages}
                isRunning={isRunning}
                canvasTitleById={canvasTitleById}
              />
            )}
            <div className="px-4 pb-4 pt-2 sm:px-6">
              <div className="mx-auto w-full max-w-[720px]">
                {pendingQuestion && (
                  <div className="ask-user-dock">
                    <QuestionsPanel
                      questions={pendingQuestion.items}
                      answers={questionAnswers}
                      customTexts={customTexts}
                      onSelect={selectAnswer}
                      onCustomText={setCustomText}
                      onSubmit={handleSubmitAnswers}
                      onCancel={handleCancelAnswers}
                      canSubmit={allQuestionsAnswered && !answering}
                      submitting={answering}
                    />
                  </div>
                )}
                <FollowUpQueue items={queuedFollowUps} />
                {composerBox}
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// 新建任务空态 — 品牌 + 居中输入框 + 精简 starter（非卡片墙）
// ════════════════════════════════════════════════════════════════════════════

const STARTERS: Array<{ label: string; prompt: string }> = [
  {
    label: 'SaaS 着陆页',
    prompt: '设计一个 SaaS 产品着陆页，包含导航栏、Hero 区域、功能特性、定价方案、客户评价与 Footer',
  },
  {
    label: '商品详情页',
    prompt: '设计一个电商商品详情页，包含商品图片、标题、价格、规格选择、购买按钮、商品描述与评价区域',
  },
  {
    label: '数据仪表盘',
    prompt: '设计一个数据分析仪表盘，包含侧边导航、概览指标、趋势图表区域与数据表格，遵循统一设计规范',
  },
]

// ════════════════════════════════════════════════════════════════════════════
// 运行中追加指令：显示在输入框上方的排队列表（可多条，回合结束后合并进时间线）
// ════════════════════════════════════════════════════════════════════════════

function FollowUpQueue({ items }: {
  items: Array<{ id: string; text: string }>
}) {
  if (items.length === 0) return null

  return (
    <div
      data-component="follow-up-queue"
      className="mb-2 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)]"
      aria-label={`已排队 ${items.length} 条指令`}
    >
      <ul className="divide-y divide-[var(--color-border-base)]">
        {items.map((m, index) => (
          <li
            key={m.id}
            className="flex items-start gap-2.5 px-3.5 py-2.5"
          >
            <span
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-layer-2)] text-[10px] font-medium tabular-nums text-[var(--color-text-faint)]"
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {m.text}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function WelcomeState({ composer, onPick, disabled }: {
  composer: ReactNode
  onPick: (text: string) => void
  disabled: boolean
}) {
  return (
    <div className="relative flex flex-1 flex-col overflow-y-auto overscroll-contain">
      <div
        className="pointer-events-none absolute inset-0 opacity-80"
        style={{
          backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32'%3E%3Crect x='15' y='15' width='2' height='2' fill='rgba(20%2C20%2C20%2C0.06)'/%3E%3C/svg%3E\")",
          backgroundSize: '32px 32px',
        }}
        aria-hidden="true"
      />
      <div className="relative mx-auto my-auto flex w-full max-w-[680px] flex-col items-center px-6 py-16">
        <div
          className="mb-6 flex h-12 w-12 items-center justify-center rounded-[14px] text-white shadow-[var(--elevation-accent)]"
          style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-indigo-500) 55%, var(--color-indigo-400) 100%)' }}
          aria-hidden="true"
        >
          <BrandMark size={22} />
        </div>
        <h1 className="text-center text-[32px] font-semibold leading-[1.18] tracking-[-0.045em] text-[var(--color-text-base)] md:text-[40px]">
          说出想法，<span className="text-[var(--color-accent)]">看见设计</span>
          <span className="welcome-caret" aria-hidden="true" />
        </h1>
        <p className="mt-3.5 mb-10 max-w-[420px] text-center text-[14px] leading-relaxed text-[var(--color-text-muted)]">
          描述需求，Design Agent 为你生成可预览、可交付的页面原型
        </p>

        <div className="w-full">{composer}</div>

        <div className="mt-7 flex w-full flex-wrap items-center justify-center gap-2">
          <span className="mr-0.5 flex items-center gap-1 text-[12px] text-[var(--color-text-faint)]">
            <Sparkles size={11} aria-hidden="true" />
            试试
          </span>
          {STARTERS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => !disabled && onPick(s.prompt)}
              disabled={disabled}
              className="rounded-full border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-1 text-[12.5px] font-medium text-[var(--color-text-muted)] transition-all duration-200 hover:border-[var(--color-accent)]/40 hover:text-[var(--color-accent-subtle-fg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
