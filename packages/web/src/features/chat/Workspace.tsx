import { useState, useRef, useEffect, useCallback, useLayoutEffect, useMemo, memo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Send, Loader2, Square, Check, ChevronDown, ChevronUp, X, Copy, ArrowDown, Monitor, Layers, Palette, Sparkles, Plus } from 'lucide-react'
import type {
  AskUserQuestionItem,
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
import { messagePreviewText } from '../../types'
import { AssistantTurn } from './message'
import { ComposerEditor, clearComposer, serializeComposer } from './ComposerEditor'
import { SessionStatusBanner } from './SessionStatusBanner'
import { resolveActiveDesignSkill, storedDesignSkillId } from '../skills/designSkillSelection'
import { BrandMark } from '../../shared/ui/BrandMark'
import { RunStatusBar } from './RunStatusBar'
import type { RuntimeConnection } from './run-status-presentation'

/** AskUserQuestion「其他/自定义」选项占位（提交时替换为自由文本） */
const CUSTOM_OPTION = '__custom__'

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
    const answers = pendingQuestion.items.map((q, i) => {
      const selected = questionAnswers[i] || []
      const mapped = selected.map((label) =>
        label === CUSTOM_OPTION ? (customTexts[i] || '').trim() : label,
      ).filter(Boolean)
      return { itemId: q.id, values: q.multiSelect ? mapped : mapped.slice(0, 1) }
    })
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
  const selectedLib = libraries.find(l => l.id === selectedLibrary)
  const canvasTitleById = useMemo(() => new Map([
    ...canvasFrames.map((frame) => [frame.frameId, frame.title] as const),
    ...canvasSections.map((section) => [section.sectionId, section.title] as const),
  ]), [canvasFrames, canvasSections])
  const allQuestionsAnswered = pendingQuestion
    ? pendingQuestion.items.every((_, i) => {
        const custom = (customTexts[i] || '').trim()
        if (custom) return true
        const selected = questionAnswers[i] || []
        if (selected.length === 0) return false
        if (selected.includes(CUSTOM_OPTION)) {
          return custom.length > 0
        }
        return true
      })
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
            selectedLib={selectedLib}
            showPacks={showPacks}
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

/** 预览 iframe 池：打开列表错峰预热；稳定 key 避免重挂载；二次 hover 瞬时切换 */
function LibraryPreviewPane({
  libraries,
  hoveredId,
  warmIds,
  onWarm,
  menuPos,
  visible,
}: {
  libraries: DesignLibrary[]
  hoveredId?: string
  warmIds: string[]
  onWarm: (id: string) => void
  menuPos: { bottom: number; left: number } | null
  visible: boolean
}) {
  const [loadedIds, setLoadedIds] = useState(() => new Set<string>())
  const [stickyId, setStickyId] = useState<string | undefined>()
  const hoveredLib = libraries.find(l => l.id === hoveredId)
  const showPane = Boolean(visible && hoveredLib?.thumbnailUrl && menuPos)

  useEffect(() => {
    if (!hoveredId) return
    onWarm(hoveredId)
  }, [hoveredId, onWarm])

  useEffect(() => {
    if (hoveredId && loadedIds.has(hoveredId)) setStickyId(hoveredId)
  }, [hoveredId, loadedIds])

  const markLoaded = useCallback((id: string) => {
    setLoadedIds(prev => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }, [])

  const waiting = Boolean(hoveredId && hoveredLib?.thumbnailUrl && !loadedIds.has(hoveredId))
  const displayId = (hoveredId && loadedIds.has(hoveredId) ? hoveredId : stickyId) ?? hoveredId

  if (warmIds.length === 0) return null

  // 隐藏时仍保持真实像素尺寸，避免浏览器丢弃 iframe 文档导致二次打开重新解析
  return createPortal(
    <div
      className={
        showPane
          ? 'pointer-events-none fixed z-[70] h-[260px] w-[420px] overflow-hidden rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] shadow-[var(--elevation-floating)]'
          : 'pointer-events-none fixed z-0 h-[260px] w-[420px] overflow-hidden opacity-0'
      }
      style={
        showPane && menuPos
          ? { bottom: menuPos.bottom, left: menuPos.left + 200 }
          : { left: -10000, top: 0 }
      }
      aria-hidden="true"
    >
      {warmIds.map(id => {
        const lib = libraries.find(l => l.id === id)
        if (!lib?.thumbnailUrl) return null
        const active = showPane && id === displayId
        return (
          <iframe
            key={id}
            src={lib.thumbnailUrl}
            title={lib.name}
            tabIndex={-1}
            sandbox="allow-scripts"
            onLoad={() => markLoaded(id)}
            className="absolute left-0 top-0 origin-top-left border-0"
            style={{
              width: 840,
              height: 520,
              transform: 'scale(0.5)',
              opacity: active && loadedIds.has(id) ? 1 : 0,
              zIndex: active ? 1 : 0,
            }}
          />
        )
      })}

      {showPane && waiting && (
        <div className="absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2 bg-[var(--color-bg-layer-1)]/85 backdrop-blur-[2px]">
          <Loader2 size={18} className="animate-spin text-[var(--color-text-faint)]" />
          <span className="text-[11px] text-[var(--color-text-faint)]">预览加载中…</span>
        </div>
      )}
    </div>,
    document.body,
  )
}

function DesignSkillChip({
  skills,
  selectedId,
  onSelect,
  onCreate,
}: {
  skills: DesignSkillInfo[]
  selectedId?: string
  onSelect: (id: string | undefined) => void
  onCreate?: () => void
}) {
  const active = resolveActiveDesignSkill(skills, selectedId)
  const activeId = active?.id
  const isDefault = active?.isDefault ?? true
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number } | null>(null)

  const builtins = useMemo(() => skills.filter((s) => s.source === 'builtin'), [skills])
  const users = useMemo(() => skills.filter((s) => s.source === 'user'), [skills])

  const triggerLabel = isDefault
    ? '设计 Skill'
    : (active?.label || active?.version || active?.name || '设计 Skill')

  const updateMenuPos = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    setMenuPos({
      bottom: window.innerHeight - rect.top + 8,
      left: rect.left,
    })
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null)
      return
    }
    updateMenuPos()
    window.addEventListener('resize', updateMenuPos)
    window.addEventListener('scroll', updateMenuPos, true)
    return () => {
      window.removeEventListener('resize', updateMenuPos)
      window.removeEventListener('scroll', updateMenuPos, true)
    }
  }, [open, updateMenuPos])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (triggerRef.current?.contains(t)) return
      const menu = document.getElementById('design-skill-menu')
      if (menu?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function pick(id: string) {
    const skill = skills.find((candidate) => candidate.id === id)
    if (!skill?.selectable) return
    onSelect(storedDesignSkillId(skill))
    setOpen(false)
  }

  const menu = open && menuPos
    ? createPortal(
      <div
        id="design-skill-menu"
        role="listbox"
        aria-label="设计 Skill"
        className="fixed z-[80] max-h-72 w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto rounded-[var(--radius-md)] bg-[var(--color-bg-layer-1)] p-1 shadow-[var(--elevation-floating)]"
        style={{ bottom: menuPos.bottom, left: menuPos.left }}
      >
        {builtins.length > 0 && (
          <div className="px-2 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-[var(--color-text-faint)]">
            内置
          </div>
        )}
        {builtins.map((s) => {
          const selected = s.id === activeId
          return (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={selected}
              aria-disabled={!s.selectable}
              disabled={!s.selectable}
              onClick={() => pick(s.id)}
              className={`flex w-full flex-col gap-0.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left ${
                selected
                  ? 'bg-[var(--alpha-dark-4)] text-[var(--color-text-base)]'
                  : 'text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
              }`}
            >
              <span className="flex items-center justify-between gap-2 text-[12px] font-medium">
                <span className="truncate">{s.label || s.name}</span>
                {selected && <Check size={12} className="shrink-0" aria-hidden="true" />}
              </span>
              {s.summary && (
                <span className="line-clamp-2 text-[11px] leading-snug text-[var(--color-text-faint)]">
                  {s.summary}
                </span>
              )}
            </button>
          )
        })}
        {users.length > 0 && (
          <>
            <div data-component="divider" className="my-1" />
            <div className="px-2 pt-1 pb-1 text-[10px] font-medium tracking-wide text-[var(--color-text-faint)]">
              自定义
            </div>
            {users.map((s) => {
              const selected = s.id === activeId
              return (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={!s.selectable}
                  disabled={!s.selectable}
                  onClick={() => pick(s.id)}
                  className={`flex w-full flex-col gap-0.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left ${
                    selected
                      ? 'bg-[var(--alpha-dark-4)] text-[var(--color-text-base)]'
                      : 'text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
                  }`}
                >
                  <span className="flex items-center justify-between gap-2 text-[12px] font-medium">
                    <span className="truncate">{s.label || s.name}</span>
                    {selected && <Check size={12} className="shrink-0" aria-hidden="true" />}
                  </span>
                  {s.summary && (
                    <span className="line-clamp-2 text-[11px] leading-snug text-[var(--color-text-faint)]">
                      {s.summary}
                    </span>
                  )}
                </button>
              )
            })}
          </>
        )}
        {onCreate && (
          <>
            <div data-component="divider" className="my-1" />
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onCreate()
              }}
              className="flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[12px] text-[var(--color-text-base)] hover:bg-[var(--alpha-dark-4)]"
            >
              <Plus size={12} aria-hidden="true" />
              创建自定义 Skill…
            </button>
          </>
        )}
      </div>,
      document.body,
    )
    : null

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
          isDefault
            ? 'text-[var(--color-text-faint)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]'
            : 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-base)]'
        }`}
        title="选择设计 Skill"
        aria-label="选择设计 Skill"
      >
        <Sparkles size={12} aria-hidden="true" />
        <span className="hide-on-mobile max-w-[9rem] truncate">{triggerLabel}</span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {!isDefault && (
        <button
          type="button"
          onClick={() => onSelect(undefined)}
          className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]"
          aria-label="清除设计 Skill（恢复默认）"
          title="清除，恢复默认"
        >
          <X size={10} aria-hidden="true" />
        </button>
      )}
      {menu}
    </div>
  )
}

function ResourcePackPicker({
  libraries, selectedLibrary, selectedLib, showPacks, onToggle, onSelect,
}: {
  libraries: DesignLibrary[]
  selectedLibrary?: string
  selectedLib?: DesignLibrary
  showPacks: boolean
  onToggle: () => void
  onSelect: (id: string | undefined) => void
}) {
  const [hoveredId, setHoveredId] = useState<string | undefined>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number } | null>(null)
  const [warmIds, setWarmIds] = useState<string[]>([])

  const onWarm = useCallback((id: string) => {
    setWarmIds(prev => {
      if (prev[0] === id) return prev
      if (prev.includes(id)) return [id, ...prev.filter(x => x !== id)]
      return [id, ...prev]
    })
  }, [])

  const updateMenuPos = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    setMenuPos({
      bottom: window.innerHeight - rect.top + 8,
      left: rect.left,
    })
  }, [])

  useLayoutEffect(() => {
    if (!showPacks) {
      setMenuPos(null)
      setHoveredId(undefined)
      return
    }
    updateMenuPos()
    window.addEventListener('resize', updateMenuPos)
    // Capture scroll from any ancestor (chat panel, welcome, etc.)
    window.addEventListener('scroll', updateMenuPos, true)
    return () => {
      window.removeEventListener('resize', updateMenuPos)
      window.removeEventListener('scroll', updateMenuPos, true)
    }
  }, [showPacks, updateMenuPos])

  // 打开列表后错峰预热有缩略图的设计系统，浏览时多半已就绪
  useEffect(() => {
    if (!showPacks) return
    const ids = libraries.filter(l => l.thumbnailUrl).map(l => l.id)
    if (ids.length === 0) return
    let i = 0
    let timer = 0
    const tick = () => {
      if (i >= ids.length) return
      const id = ids[i++]!
      setWarmIds(prev => (prev.includes(id) ? prev : [...prev, id]))
      timer = window.setTimeout(tick, 140)
    }
    timer = window.setTimeout(tick, 40)
    return () => window.clearTimeout(timer)
  }, [showPacks, libraries])

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        ref={triggerRef}
        onClick={onToggle}
        aria-expanded={showPacks}
        aria-haspopup="listbox"
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
          selectedLib
            ? 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-base)]'
            : 'text-[var(--color-text-faint)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]'
        }`}
        title="选择设计系统"
        aria-label="选择设计系统"
      >
        <Palette size={12} aria-hidden="true" />
        <span className="hide-on-mobile max-w-[7rem] truncate">{selectedLib ? selectedLib.name : '设计系统'}</span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {selectedLib && (
        <button
          type="button"
          onClick={() => onSelect(undefined)}
          className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]"
          aria-label={`清除设计系统 ${selectedLib.name}`}
          title="清除设计系统"
        >
          <X size={10} aria-hidden="true" />
        </button>
      )}

      <LibraryPreviewPane
        libraries={libraries}
        hoveredId={hoveredId}
        warmIds={warmIds}
        onWarm={onWarm}
        menuPos={menuPos}
        visible={showPacks}
      />

      {showPacks && menuPos && createPortal(
        <>
          <div className="fixed inset-0 z-[60]" onClick={onToggle} aria-hidden="true" />
          <div
            className="fixed z-[70]"
            style={{ bottom: menuPos.bottom, left: menuPos.left }}
            onMouseLeave={() => setHoveredId(undefined)}
          >
            <div
              className="max-h-72 w-48 overflow-y-auto overscroll-contain rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)]"
              role="listbox"
              aria-label="设计系统列表"
            >
              <button
                onClick={() => onSelect(undefined)}
                onMouseEnter={() => setHoveredId(undefined)}
                onFocus={() => setHoveredId(undefined)}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-[12px] hover:bg-[var(--alpha-dark-4)] ${!selectedLibrary ? 'text-[var(--color-text-accent)]' : 'text-[var(--color-text-muted)]'}`}
              >
                <span>不使用设计系统</span>
                {!selectedLibrary && <Check size={12} aria-hidden="true" />}
              </button>
              {libraries.length === 0 ? (
                <div className="border-t border-[var(--color-border-muted)] px-3 py-3 text-center text-[11px] text-[var(--color-text-faint)]">暂无设计系统</div>
              ) : libraries.map((lib) => (
                <button
                  key={lib.id}
                  onClick={() => onSelect(lib.id)}
                  onMouseEnter={() => setHoveredId(lib.id)}
                  onFocus={() => setHoveredId(lib.id)}
                  className={`flex w-full items-center gap-2 border-t border-[var(--color-border-muted)] px-3 py-2 text-left hover:bg-[var(--alpha-dark-4)] ${lib.id === selectedLibrary ? 'bg-[var(--color-bg-layer-2)]' : ''}`}
                >
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--color-text-base)]">
                    {lib.name}
                  </span>
                  {lib.id === selectedLibrary && <Check size={12} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />}
                </button>
              ))}
            </div>
          </div>
        </>,
        document.body,
      )}
    </div>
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

// ════════════════════════════════════════════════════════════════════════════
// 消息流区域 — 智能滚动 + 统一左对齐消息布局
// ════════════════════════════════════════════════════════════════════════════

function ChatContent({ messages, isRunning, canvasTitleById }: {
  messages: Message[]
  isRunning: boolean
  canvasTitleById: ReadonlyMap<string, string>
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const userScrolledUp = useRef(false)

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior })
  }, [])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const atBottom = distFromBottom < 40
    userScrolledUp.current = !atBottom
    setShowScrollBtn(!atBottom)
  }

  useEffect(() => {
    if (!userScrolledUp.current) {
      scrollToBottom('smooth')
    }
  }, [messages, scrollToBottom])

  useEffect(() => {
    if (isRunning) {
      userScrolledUp.current = false
      scrollToBottom('auto')
    }
  }, [isRunning, scrollToBottom])

  return (
    <div className="relative flex-1 overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto overscroll-contain px-4 py-6 sm:px-6"
        role="region"
        aria-label="对话消息"
        aria-live="polite"
      >
        <div className="mx-auto max-w-[720px]">
          {messages.length === 0 && (
            <div className="flex h-40 items-center justify-center text-[13px] text-[var(--color-text-faint)]">
              发送消息开始设计
            </div>
          )}

          {messages.map((m, i) => {
            const isLastAssistant = m.role === 'assistant' && i === messages.length - 1
            return (
              <MessageRow
                key={m.id}
                message={m}
                streaming={isLastAssistant && isRunning}
                canvasTitleById={canvasTitleById}
              />
            )
          })}
        </div>
      </div>

      {showScrollBtn && (
        <button
          onClick={() => {
            userScrolledUp.current = false
            scrollToBottom('smooth')
          }}
          className="absolute bottom-4 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-[var(--radius-lg)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)] transition-opacity hover:bg-[var(--color-bg-layer-1)]"
          title="滚动到底部"
          aria-label="滚动到底部"
        >
          <ArrowDown size={14} className="text-[var(--color-text-muted)]" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

// memo：流式期间 messages 数组高频重建，未变化的消息（含昂贵的 markdown 渲染）不重复渲染
const MessageRow = memo(function MessageRow({ message, streaming, canvasTitleById }: {
  message: Message
  streaming?: boolean
  canvasTitleById: ReadonlyMap<string, string>
}) {
  const isUser = message.role === 'user'
  const [copied, setCopied] = useState(false)
  const preview = useMemo(() => messagePreviewText(message), [message])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(preview)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  if (isUser) {
    const delivery = message.role === 'user' ? message.delivery : undefined
    const isDropped = delivery === 'dropped'
    return (
      <div className="mb-5" data-component="session-turn">
        <div
          data-component="user-message"
          data-delivery={delivery || 'accepted'}
        >
          <div data-slot="user-message-body">
            {isDropped && (
              <div
                data-slot="user-message-delivery"
                className="mb-1.5 flex items-center justify-end gap-1.5 text-[11px] text-[var(--color-text-faint)]"
                role="status"
              >
                <span>未执行</span>
              </div>
            )}
            <div data-slot="user-message-text">
              {message.text}
            </div>
            {message.canvasAttachments?.length ? (
              <div className="mt-2 flex flex-wrap justify-end gap-1.5" aria-label="本轮画布上下文">
                {message.canvasAttachments.map((attachment) => {
                  const id = attachment.kind === 'canvas_section'
                    ? attachment.sectionId
                    : attachment.frameId
                  const title = canvasTitleById.get(id)
                    ?? (attachment.kind === 'canvas_section' ? 'Section' : 'Frame')
                  return (
                    <span key={`${attachment.kind}:${id}`} className="flex h-6 max-w-48 items-center gap-1 border border-[var(--color-border-base)] px-2 text-[10px] text-[var(--color-text-faint)]" title={title}>
                      {attachment.kind === 'canvas_section' ? <Layers size={10} /> : <Monitor size={10} />}
                      <span className="truncate">{title}</span>
                    </span>
                  )
                })}
              </div>
            ) : null}
            <div data-slot="user-message-copy-wrapper">
              <button
                onClick={handleCopy}
                className="flex items-center gap-1 text-[11px] text-[var(--color-text-faint)] hover:text-[var(--color-text-muted)]"
                aria-label="复制消息"
              >
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const parts = message.parts
  if (parts.length === 0 && !streaming) return null

  return (
    <div className="mb-10" data-component="session-turn">
      <div data-component="assistant-message">
        <div data-slot="turn-avatar" aria-hidden="true">
          <BrandMark size={11} />
        </div>
        <div data-slot="session-turn-assistant-content" className="w-full">
          <AssistantTurn
            parts={parts}
            streaming={streaming}
            outcome={message.outcome}
            startedAt={message.createdAt}
            endedAt={message.completedAt}
          />
        </div>
      </div>
    </div>
  )
})

// ════════════════════════════════════════════════════════════════════════════
// 问题面板 — Claude Code 风格 AskUserQuestion（扁平行 + 键盘提示）
// ════════════════════════════════════════════════════════════════════════════

const CUSTOM_MAX_LEN = 500

function QuestionsPanel({
  questions, answers, customTexts, onSelect, onCustomText, onSubmit, onCancel, canSubmit, submitting,
}: {
  questions: AskUserQuestionItem[]
  answers: string[][]
  customTexts: string[]
  onSelect: (questionIndex: number, label: string, multiSelect: boolean) => void
  onCustomText: (questionIndex: number, text: string) => void
  onSubmit: () => void
  onCancel: () => void
  canSubmit: boolean
  submitting?: boolean
}) {
  const [tab, setTab] = useState(0)
  /** 键盘高亮行：0..options.length-1 为预设，options.length 为「其他」 */
  const [focusIdx, setFocusIdx] = useState(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const otherInputRef = useRef<HTMLInputElement>(null)
  const total = questions.length

  useEffect(() => {
    setTab(0)
    setFocusIdx(0)
  }, [questions])

  const current = Math.min(tab, total - 1)
  const q = questions[current]
  const multi = q?.multiSelect ?? false
  const selected = answers[current] || []
  const customText = customTexts[current] || ''
  const customPicked = selected.includes(CUSTOM_OPTION) || customText.trim().length > 0
  const optionCount = q?.options.length ?? 0
  const rowCount = optionCount + 1 // + 其他
  const isLast = current >= total - 1
  const currentAnswered = (() => {
    if (!q) return false
    if (customText.trim()) return true
    const sel = selected.filter((l) => l !== CUSTOM_OPTION)
    return sel.length > 0
  })()

  const goNext = useCallback(() => {
    if (isLast) {
      if (canSubmit && !submitting) onSubmit()
      return
    }
    if (!currentAnswered) return
    setTab((t) => Math.min(t + 1, total - 1))
    setFocusIdx(0)
  }, [isLast, canSubmit, submitting, onSubmit, currentAnswered, total])

  const goPrev = useCallback(() => {
    setTab((t) => Math.max(t - 1, 0))
    setFocusIdx(0)
  }, [])

  const pickFocused = useCallback(() => {
    if (!q) return
    if (focusIdx >= optionCount) {
      otherInputRef.current?.focus()
      return
    }
    const opt = q.options[focusIdx]
    if (opt) onSelect(current, opt.label, multi)
  }, [q, focusIdx, optionCount, onSelect, current, multi])

  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    el.focus({ preventScroll: true })
  }, [current, questions])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (submitting) return
      const target = e.target as HTMLElement | null
      const inOther = target === otherInputRef.current
        || otherInputRef.current?.contains(target ?? null)

      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
        return
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        if (inOther && !customText.trim() && !currentAnswered) return
        e.preventDefault()
        goNext()
        return
      }

      if (inOther) return

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setFocusIdx((i) => Math.min(i + 1, rowCount - 1))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setFocusIdx((i) => Math.max(i - 1, 0))
        return
      }
      if (e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault()
        pickFocused()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    submitting, onCancel, goNext, pickFocused, rowCount, customText, currentAnswered,
  ])

  // 切题后若 focus 越界则归零
  useEffect(() => {
    setFocusIdx((i) => Math.min(i, Math.max(0, rowCount - 1)))
  }, [rowCount, current])

  if (!q) return null

  const primaryLabel = submitting ? '提交中…' : isLast ? '提交' : '下一步'
  const primaryDisabled = submitting || (isLast ? !canSubmit : !currentAnswered)

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-component="ask-user-card"
      className="ask-user-card animate-slide-in outline-none"
      role="dialog"
      aria-label={q.question}
    >
      <div data-slot="ask-user-header">
        <div data-slot="ask-user-title-block">
          {q.header && <div data-slot="ask-user-header-label">{q.header}</div>}
          <h2 data-slot="ask-user-question">{q.question}</h2>
          {multi && <div data-slot="ask-user-hint">可多选</div>}
        </div>
        <div data-slot="ask-user-header-actions">
          {total > 1 && (
            <div data-slot="ask-user-stepper" role="group" aria-label="问题进度">
              <button
                type="button"
                data-slot="ask-user-step-btn"
                onClick={goPrev}
                disabled={current <= 0}
                aria-label="上一题"
              >
                <ChevronUp size={14} aria-hidden="true" />
              </button>
              <span data-slot="ask-user-step-label">{current + 1} of {total}</span>
              <button
                type="button"
                data-slot="ask-user-step-btn"
                onClick={() => {
                  if (currentAnswered) goNext()
                }}
                disabled={current >= total - 1 || !currentAnswered}
                aria-label="下一题"
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            type="button"
            data-slot="ask-user-close"
            onClick={onCancel}
            disabled={!!submitting}
            aria-label="取消提问"
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div data-slot="ask-user-options" role="listbox" aria-multiselectable={multi || undefined}>
        {q.options.map((opt, i) => {
          const picked = selected.includes(opt.label)
          const focused = focusIdx === i
          return (
            <button
              key={opt.label}
              type="button"
              role="option"
              aria-selected={picked}
              data-slot="ask-user-option"
              data-picked={picked ? 'true' : undefined}
              data-focused={focused ? 'true' : undefined}
              onClick={() => {
                setFocusIdx(i)
                onSelect(current, opt.label, multi)
              }}
              onMouseEnter={() => setFocusIdx(i)}
            >
              <span data-slot="ask-user-option-main">
                <span data-slot="ask-user-option-label">{opt.label}</span>
                {opt.description && (
                  <span data-slot="ask-user-option-desc" title={opt.description}>
                    {opt.description}
                  </span>
                )}
              </span>
              {multi && picked && (
                <Check size={14} data-slot="ask-user-option-check" aria-hidden="true" />
              )}
              {focused && !multi && (
                <span data-slot="ask-user-option-keys" aria-hidden="true">
                  <span data-slot="ask-kbd-mini">↑</span>
                  <span data-slot="ask-kbd-mini">↓</span>
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div
        data-slot="ask-user-other"
        data-focused={focusIdx === optionCount ? 'true' : undefined}
        data-picked={customPicked ? 'true' : undefined}
        onClick={() => {
          setFocusIdx(optionCount)
          otherInputRef.current?.focus()
        }}
      >
        <span data-slot="ask-user-other-label">其他</span>
        <input
          ref={otherInputRef}
          id={`ask-user-other-${current}`}
          name="ask-user-other"
          data-slot="ask-user-other-input"
          type="text"
          value={customText}
          maxLength={CUSTOM_MAX_LEN}
          placeholder="请输入"
          aria-label="其他答案"
          onChange={(e) => onCustomText(current, e.target.value)}
          onFocus={() => setFocusIdx(optionCount)}
        />
        <span data-slot="ask-user-other-count">
          {customText.length}/{CUSTOM_MAX_LEN}
        </span>
      </div>

      <div data-slot="ask-user-footer">
        <button
          type="button"
          data-slot="ask-user-btn-cancel"
          onClick={onCancel}
          disabled={!!submitting}
        >
          取消
          <kbd data-slot="ask-kbd">ESC</kbd>
        </button>
        <button
          type="button"
          data-slot="ask-user-btn-primary"
          onClick={goNext}
          disabled={primaryDisabled}
        >
          {submitting && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
          {primaryLabel}
          {!submitting && <kbd data-slot="ask-kbd" data-on-dark="true">↵</kbd>}
        </button>
      </div>
    </div>
  )
}
