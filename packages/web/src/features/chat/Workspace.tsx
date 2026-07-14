import { useState, useRef, useEffect, forwardRef, useCallback, useMemo } from 'react'
import { Send, Loader2, Square, Sparkles, Layout, ShoppingBag, Palette, Check, ChevronDown, PanelLeft, PanelRight, X, Copy, ArrowDown, Monitor } from 'lucide-react'
import type { ChatSession, Message, AskUserQuestionItem, DesignLibrary, Part } from '../../types'
import { messagePreviewText } from '../../types'
import { AgentTimeline } from './AgentTimeline'
import { deriveTasksFromParts, TaskProgressAffordance } from './TaskProgress'
import { ComposerEditor, clearComposer, parseComposerMarkup, serializeComposer } from './ComposerEditor'
import { SessionStatusBanner } from './SessionStatusBanner'

/** AskUserQuestion「其他/自定义」选项占位（提交时替换为自由文本） */
const CUSTOM_OPTION = '__custom__'

export type ComposerAttachment = {
  pageId: string
  title: string
  path: string
}

interface Props {
  session: ChatSession | null
  messages: Message[]
  pendingQuestion: { messageId: string; questions: AskUserQuestionItem[] } | null
  libraries: DesignLibrary[]
  selectedLibrary?: string
  onSelectLibrary: (id: string | undefined) => void
  onSend: (text: string, resourcePack?: string) => void | Promise<void>
  onStop: () => void
  onAnswer: (answers: string[]) => Promise<void> | void
  sending: boolean
  stopping?: boolean
  leftPanelOpen?: boolean
  rightPanelOpen?: boolean
  canvasPageCount?: number
  onToggleLeftPanel?: () => void
  onToggleRightPanel?: () => void
  /** 画布「添加到对话」：插入输入框内联 chip */
  pendingPageInsert?: ComposerAttachment | null
  onPendingPageInsertConsumed?: () => void
}

export function Workspace({
  session, messages, pendingQuestion,
  libraries, selectedLibrary, onSelectLibrary,
  onSend, onStop, onAnswer, sending, stopping,
  leftPanelOpen, rightPanelOpen, canvasPageCount, onToggleLeftPanel, onToggleRightPanel,
  pendingPageInsert, onPendingPageInsertConsumed,
}: Props) {
  const [composerEmpty, setComposerEmpty] = useState(true)
  const [questionAnswers, setQuestionAnswers] = useState<string[][]>([])
  const [customTexts, setCustomTexts] = useState<string[]>([])
  const [answering, setAnswering] = useState(false)
  const [showPacks, setShowPacks] = useState(false)
  const [bannerDismissedKey, setBannerDismissedKey] = useState<string | null>(null)
  const editorRef = useRef<HTMLDivElement | null>(null)

  const bannerKey = session
    ? `${session.id}:${session.endedReason ?? ''}:${session.endedAt ?? 0}`
    : null
  const showStatusBanner = Boolean(bannerKey && bannerKey !== bannerDismissedKey)

  useEffect(() => {
    if (pendingQuestion) {
      setQuestionAnswers(pendingQuestion.questions.map(() => []))
      setCustomTexts(pendingQuestion.questions.map(() => ''))
      setAnswering(false)
    }
  }, [pendingQuestion])

  const headerTasks = useMemo(() => {
    if (session?.status !== 'running') return []
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
    const parts: Part[] = lastAssistant?.role === 'assistant' ? lastAssistant.parts : []
    return deriveTasksFromParts(parts)
  }, [messages, session?.status])

  async function handleSubmit() {
    const el = editorRef.current
    if (!el || sending) return
    const text = serializeComposer(el)
    if (!text) return
    try {
      await onSend(text, selectedLibrary)
      clearComposer(el)
      setComposerEmpty(true)
    } catch {
      // 发送失败保留输入
    }
  }

  async function handleSubmitAnswers() {
    if (!pendingQuestion || answering) return
    const answers = pendingQuestion.questions.map((q, i) => {
      const selected = questionAnswers[i] || []
      const mapped = selected.map((label) =>
        label === CUSTOM_OPTION ? (customTexts[i] || '').trim() : label,
      ).filter(Boolean)
      return q.multiSelect ? mapped.join(', ') : (mapped[0] || '')
    })
    if (answers.some(a => !a)) return
    setAnswering(true)
    try {
      await onAnswer(answers)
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
  }

  function setCustomText(questionIndex: number, text: string) {
    setCustomTexts(prev => {
      const next = [...prev]
      next[questionIndex] = text
      return next
    })
  }

  const isRunning = session?.status === 'running'
  const selectedLib = libraries.find(l => l.id === selectedLibrary)
  const allQuestionsAnswered = pendingQuestion
    ? pendingQuestion.questions.every((_, i) => {
        const selected = questionAnswers[i] || []
        if (selected.length === 0) return false
        if (selected.includes(CUSTOM_OPTION)) {
          return (customTexts[i] || '').trim().length > 0
        }
        return true
      })
    : false

  const canSend = !composerEmpty && !sending

  return (
    <main data-component="panel" className="flex h-full w-full flex-col overflow-hidden bg-[var(--color-bg-deep)]">
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {isRunning && <div className="agent-progress-bar" aria-hidden="true" />}

        <header className="flex h-12 items-center justify-between gap-2 border-b border-[var(--color-border-base)] px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            {onToggleLeftPanel && (
              <button
                onClick={onToggleLeftPanel}
                data-component="icon-button"
                data-variant="ghost-muted"
                data-size="large"
                className={`hidden lg:flex ${leftPanelOpen ? 'text-[var(--color-text-base)]' : 'text-[var(--color-text-faint)]'}`}
                title={leftPanelOpen ? '收起任务列表' : '展开任务列表'}
                aria-label={leftPanelOpen ? '收起任务列表' : '展开任务列表'}
                aria-expanded={leftPanelOpen}
              >
                <PanelLeft size={15} aria-hidden="true" />
              </button>
            )}
            <h1 className="truncate text-[13px] font-medium">
              {session?.title || '新建设计'}
            </h1>
            {isRunning && (
              <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--color-state-info-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-accent)]">
                <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                执行中
              </div>
            )}
          </div>
          <div className="relative flex shrink-0 items-center gap-1">
            <TaskProgressAffordance tasks={headerTasks} />
            {onToggleRightPanel && (
              <button
                onClick={onToggleRightPanel}
                data-component="icon-button"
                data-variant="ghost-muted"
                data-size="large"
                className={`relative hidden lg:flex ${rightPanelOpen ? 'text-[var(--color-text-base)]' : 'text-[var(--color-text-faint)]'}`}
                title={rightPanelOpen ? '收起预览画布' : '展开预览画布'}
                aria-label={rightPanelOpen ? '收起预览画布' : '展开预览画布'}
                aria-expanded={rightPanelOpen}
              >
                <PanelRight size={15} aria-hidden="true" />
                {!!canvasPageCount && canvasPageCount > 0 && !rightPanelOpen && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--color-bg-accent)] px-1 text-[9px] font-bold text-[var(--color-text-inverse)]">
                    {canvasPageCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </header>

        {showStatusBanner ? (
          <SessionStatusBanner
            session={session}
            onDismiss={() => setBannerDismissedKey(bannerKey)}
            onRetryFocus={() => editorRef.current?.focus()}
          />
        ) : null}

        {messages.length === 0 && !pendingQuestion ? (
          <WelcomeState
            onPick={(t) => onSend(t, selectedLibrary)}
            disabled={sending || isRunning}
          />
        ) : (
          <ChatContent
            messages={messages}
            isRunning={isRunning}
          />
        )}

        <div className="px-4 pb-4 pt-2 sm:px-6">
          <div className="mx-auto w-full max-w-[720px]">
            {pendingQuestion && (
              <div className="ask-user-dock">
                <QuestionsPanel
                  questions={pendingQuestion.questions}
                  answers={questionAnswers}
                  customTexts={customTexts}
                  onSelect={selectAnswer}
                  onCustomText={setCustomText}
                  onSubmit={handleSubmitAnswers}
                  canSubmit={allQuestionsAnswered && !answering}
                  submitting={answering}
                />
              </div>
            )}
            <div
              className="rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)] transition-[border-color,box-shadow] focus-within:border-[var(--color-border-focus)] focus-within:shadow-[0_0_0_3px_var(--alpha-dark-8),var(--elevation-raised)]"
            >
              <ComposerEditor
                editorRef={editorRef}
                pendingInsert={pendingPageInsert}
                onPendingInsertConsumed={onPendingPageInsertConsumed}
                disabled={sending}
                placeholder={
                  isRunning
                    ? '追加指令调整方向（将注入当前会话）…'
                    : '描述你要设计的页面，例如：设计一个 SaaS 产品着陆页…'
                }
                onEmptyChange={setComposerEmpty}
                onSubmit={handleSubmit}
              />
              <div className="flex items-center justify-between px-3 pb-2.5">
                <div className="flex items-center gap-1">
                  <ResourcePackPicker
                    libraries={libraries}
                    selectedLibrary={selectedLibrary}
                    selectedLib={selectedLib}
                    showPacks={showPacks}
                    onToggle={() => setShowPacks(v => !v)}
                    onSelect={(id) => { onSelectLibrary(id); setShowPacks(false) }}
                  />
                  <div className="hidden items-center gap-1 text-[11px] text-[var(--color-text-faint)] sm:flex">
                    <kbd className="rounded border border-[var(--color-border-base)] bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 font-sans text-[10px]">Enter</kbd>
                    <span>发送</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {isRunning && (
                    <button
                      onClick={onStop}
                      disabled={stopping}
                      className="flex h-7 items-center gap-1.5 rounded-md bg-[var(--color-state-danger-fg)] px-3 text-[12px] font-medium text-[var(--color-text-inverse)] transition-colors active:scale-95 disabled:opacity-60"
                      title="停止执行"
                      aria-label="停止执行"
                    >
                      {stopping
                        ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        : <Square size={12} className="fill-current" aria-hidden="true" />}
                      停止
                    </button>
                  )}
                  <button
                    onClick={handleSubmit}
                    disabled={!canSend}
                    className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--color-bg-accent)] text-[var(--color-text-inverse)] transition-colors active:scale-95 disabled:opacity-30"
                    title={isRunning ? '追加指令（注入当前会话）' : '发送'}
                    aria-label="发送消息"
                  >
                    {sending ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Send size={13} aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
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
  const hoveredLib = libraries.find(l => l.id === hoveredId)

  useEffect(() => {
    if (!showPacks) setHoveredId(undefined)
  }, [showPacks])

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        onClick={onToggle}
        aria-expanded={showPacks}
        aria-haspopup="listbox"
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
          selectedLib
            ? 'bg-[var(--color-state-info-bg)] text-[var(--color-text-accent)]'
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
      {showPacks && (
        <>
          <div className="fixed inset-0 z-10" onClick={onToggle} aria-hidden="true" />
          <div
            className="absolute bottom-9 left-0 z-20 flex items-end gap-2"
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
                  className={`flex w-full items-center gap-2 border-t border-[var(--color-border-muted)] px-3 py-2 text-left hover:bg-[var(--alpha-dark-4)] ${lib.id === selectedLibrary ? 'bg-[var(--color-state-info-bg)]' : ''}`}
                >
                  <span className={`min-w-0 flex-1 truncate text-[12px] font-medium ${lib.id === selectedLibrary ? 'text-[var(--color-text-accent)]' : 'text-[var(--color-text-base)]'}`}>
                    {lib.name}
                  </span>
                  {lib.id === selectedLibrary && <Check size={12} className="shrink-0 text-[var(--color-text-accent)]" aria-hidden="true" />}
                </button>
              ))}
            </div>
            {hoveredLib?.thumbnailUrl && (
              <div
                className="pointer-events-none relative h-[260px] w-[420px] shrink-0 overflow-hidden rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)]"
                aria-hidden="true"
              >
                <iframe
                  key={hoveredLib.id}
                  src={hoveredLib.thumbnailUrl}
                  title={`${hoveredLib.name} 预览`}
                  tabIndex={-1}
                  sandbox="allow-scripts"
                  className="absolute left-0 top-0 origin-top-left border-0"
                  style={{ width: 840, height: 520, transform: 'scale(0.5)' }}
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function WelcomeState({ onPick, disabled }: { onPick: (text: string) => void; disabled: boolean }) {
  const examples = [
    {
      icon: Layout,
      title: 'SaaS 着陆页',
      desc: 'Hero + 功能卡片 + 定价方案 + Footer',
      prompt: '设计一个 SaaS 产品着陆页，包含导航栏、Hero 区域、功能特性（3 列卡片）、定价方案（3 个套餐）、客户评价、Footer',
      gradient: 'from-sky-100 via-cyan-100 to-blue-100',
    },
    {
      icon: ShoppingBag,
      title: '电商详情页',
      desc: '商品图 + 规格 + 评价 + 购买',
      prompt: '设计一个电商商品详情页，包含商品图片、标题、价格、规格选择、购买按钮、商品描述、评价区域',
      gradient: 'from-orange-100 via-rose-100 to-amber-100',
    },
    {
      icon: Sparkles,
      title: '单按钮组件',
      desc: '渐变色 + hover 动效',
      prompt: '设计一个现代风格的蓝色渐变按钮，带 hover 效果和点击动画',
      gradient: 'from-violet-100 via-fuchsia-100 to-purple-100',
    },
  ]
  return (
    <div className="flex flex-1 items-center justify-center overflow-y-auto px-6 py-8">
      <div className="w-full max-w-[560px]">
        <div className="mb-6 text-center">
          <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-[var(--color-bg-accent)] to-[var(--color-bg-accent-secondary)] shadow-[var(--elevation-raised)]">
            <Sparkles size={22} className="text-[var(--color-text-inverse)]" aria-hidden="true" />
          </div>
          <h2 className="mb-1.5 text-[20px] font-semibold tracking-tight">
            用 AI 做设计
          </h2>
          <p className="text-[13px] text-[var(--color-text-faint)]">
            描述需求，生成可预览的 HTML 页面原型
          </p>
        </div>
        <p className="mb-3 text-[11px] font-medium uppercase tracking-wider text-[var(--color-text-faint)]">
          快速开始
        </p>
        <div className="grid grid-cols-1 gap-2.5">
          {examples.map((ex) => {
            const Icon = ex.icon
            return (
              <button
                key={ex.title}
                onClick={() => !disabled && onPick(ex.prompt)}
                disabled={disabled}
                className="group flex items-center gap-3 overflow-hidden rounded-lg border border-[var(--color-border-muted)] bg-[var(--color-bg-base)] p-3 text-left transition-[border-color,box-shadow,transform] hover:border-[var(--color-text-accent)]/30 hover:shadow-[var(--elevation-raised)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br ${ex.gradient}`}>
                  <Icon size={18} className="text-[var(--color-text-muted)] opacity-70 transition-transform group-hover:scale-110" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--color-text-base)]">{ex.title}</div>
                  <div className="mt-0.5 truncate text-[12px] text-[var(--color-text-faint)]">{ex.desc}</div>
                </div>
              </button>
            )
          })}
        </div>
        <p className="mt-4 text-center text-[12px] text-[var(--color-text-faint)]">
          或在下方输入框直接描述你的设计需求
        </p>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// 消息流区域 — 智能滚动 + 统一左对齐消息布局
// ════════════════════════════════════════════════════════════════════════════

const ChatContent = forwardRef<HTMLDivElement, {
  messages: Message[]
  isRunning: boolean
}>(({ messages, isRunning }, _ref) => {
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
          className="absolute bottom-4 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)] transition-opacity hover:bg-[var(--color-bg-layer-1)]"
          title="滚动到底部"
          aria-label="滚动到底部"
        >
          <ArrowDown size={14} className="text-[var(--color-text-muted)]" aria-hidden="true" />
        </button>
      )}
    </div>
  )
})
ChatContent.displayName = 'ChatContent'

function MessageRow({ message, streaming }: {
  message: Message
  streaming?: boolean
}) {
  const isUser = message.role === 'user'
  const [copied, setCopied] = useState(false)
  const preview = messagePreviewText(message)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(preview)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  if (isUser) {
    const parts = parseComposerMarkup(message.text)
    return (
      <div className="mb-6" data-component="session-turn">
        <div data-component="user-message">
          <div data-slot="user-message-body">
            <div data-slot="user-message-text">
              {parts.map((p, i) =>
                p.type === 'page' ? (
                  <span key={`${p.path}-${i}`} className="composer-page-chip-inline" title={p.path}>
                    <Monitor size={11} aria-hidden="true" />
                    {p.title}
                  </span>
                ) : (
                  <span key={i}>{p.value}</span>
                ),
              )}
            </div>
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
    <div className="mb-6" data-component="session-turn">
      <div data-component="assistant-message">
        <div data-slot="session-turn-assistant-content" className="w-full">
          <AgentTimeline parts={parts} streaming={streaming} inline />
        </div>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// 问题面板 — Agent 向用户提问
// ════════════════════════════════════════════════════════════════════════════

function QuestionsPanel({
  questions, answers, customTexts, onSelect, onCustomText, onSubmit, canSubmit, submitting,
}: {
  questions: AskUserQuestionItem[]
  answers: string[][]
  customTexts: string[]
  onSelect: (questionIndex: number, label: string, multiSelect: boolean) => void
  onCustomText: (questionIndex: number, text: string) => void
  onSubmit: () => void
  canSubmit: boolean
  submitting?: boolean
}) {
  const [tab, setTab] = useState(0)
  const total = questions.length
  // 新一轮提问到来时回到第一题（questions 引用变化即触发）
  useEffect(() => { setTab(0) }, [questions])

  const current = Math.min(tab, total - 1)
  const q = questions[current]
  if (!q) return null

  const multi = q.multiSelect ?? false
  const selected = answers[current] || []
  const customPicked = selected.includes(CUSTOM_OPTION)
  const answered = (i: number) => {
    const sel = answers[i] || []
    if (sel.length === 0) return false
    if (sel.includes(CUSTOM_OPTION)) return (customTexts[i] || '').trim().length > 0
    return true
  }
  const isLast = current >= total - 1

  const goNext = () => {
    if (isLast) { onSubmit(); return }
    setTab(t => Math.min(t + 1, total - 1))
  }
  const goBack = () => setTab(t => Math.max(t - 1, 0))

  function renderChoice(
    key: string,
    label: string,
    description: string | undefined,
    picked: boolean,
    onClick: () => void,
  ) {
    return (
      <button
        key={key}
        type="button"
        onClick={onClick}
        aria-pressed={picked}
        className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-[border-color,background-color,box-shadow] ${
          picked
            ? 'border-[var(--color-text-accent)]/30 bg-[var(--color-state-info-bg)]'
            : 'border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] hover:bg-[var(--color-bg-base)]'
        }`}
      >
        <span className="mt-px flex h-4 w-4 shrink-0 items-center justify-center">
          {multi ? (
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors ${
                picked
                  ? 'border-[var(--color-bg-accent)] bg-[var(--color-bg-accent)] text-[var(--color-text-inverse)]'
                  : 'border-[var(--color-border-strong)]'
              }`}
            >
              {picked && <Check size={11} strokeWidth={3} aria-hidden="true" />}
            </span>
          ) : (
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-full border transition-colors ${
                picked ? 'border-[var(--color-bg-accent)]' : 'border-[var(--color-border-strong)]'
              }`}
            >
              {picked && <span className="h-2 w-2 rounded-full bg-[var(--color-bg-accent)]" aria-hidden="true" />}
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[13px] font-medium leading-relaxed text-[var(--color-text-base)]">{label}</span>
          {description && (
            <span className="text-[12px] leading-relaxed text-[var(--color-text-faint)]">{description}</span>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className="mb-6 animate-slide-in overflow-hidden rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)]">
      <div className="px-4 pt-3 pb-2">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-accent)]">
            {total > 1 ? `问题 ${current + 1} / ${total}` : '需要你的确认'}
          </div>
          {total > 1 && (
            <div className="flex items-center gap-1.5" role="tablist" aria-label="问题进度">
              {questions.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setTab(i)}
                  aria-label={`跳到问题 ${i + 1}`}
                  aria-current={i === current ? 'true' : undefined}
                  className="group flex h-3 w-3 items-center justify-center rounded-full"
                >
                  <span
                    className={`block h-[3px] w-3 rounded-full transition-colors ${
                      i === current
                        ? 'bg-[var(--color-bg-accent)]'
                        : answered(i)
                          ? 'bg-[var(--color-text-accent)]'
                          : 'bg-[var(--color-border-strong)] group-hover:bg-[var(--color-text-faint)]'
                    }`}
                  />
                </button>
              ))}
            </div>
          )}
        </div>

        {q.header && (
          <div className="text-[12px] font-medium text-[var(--color-text-faint)]">{q.header}</div>
        )}
        <div className="mt-0.5 text-[14px] font-medium leading-relaxed text-[var(--color-text-base)]">
          {q.question}
        </div>
        <div className="mb-2 mt-1 text-[12px] text-[var(--color-text-faint)]">
          {multi ? '可多选' : '单选'}
        </div>

        <div className="flex flex-col gap-1.5">
          {q.options.map((opt) =>
            renderChoice(
              opt.label,
              opt.label,
              opt.description,
              selected.includes(opt.label),
              () => onSelect(current, opt.label, multi),
            ),
          )}
          {renderChoice(
            CUSTOM_OPTION,
            '其他 / 自定义',
            '输入你自己的答案',
            customPicked,
            () => onSelect(current, CUSTOM_OPTION, multi),
          )}
          {customPicked && (
            <textarea
              value={customTexts[current] || ''}
              onChange={(e) => onCustomText(current, e.target.value)}
              placeholder="请输入自定义答案…"
              rows={2}
              className="mt-0.5 w-full resize-none rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] px-3 py-2 text-[13px] text-[var(--color-text-base)] placeholder:text-[var(--color-text-faint)] focus:border-[var(--color-border-focus)] focus:outline-none"
              aria-label="自定义答案"
            />
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] px-4 py-2.5">
        {current > 0 && (
          <button
            type="button"
            onClick={goBack}
            className="rounded-md px-3 py-1.5 text-[13px] font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-base)] hover:text-[var(--color-text-base)]"
          >
            上一题
          </button>
        )}
        <button
          type="button"
          onClick={goNext}
          disabled={(isLast && !canSubmit) || !!submitting}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--color-bg-accent)] px-4 py-1.5 text-[13px] font-medium text-[var(--color-text-inverse)] transition-[opacity,transform] hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting ? (
            <>
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              提交中…
            </>
          ) : isLast ? '确认' : '下一题'}
        </button>
      </div>
    </div>
  )
}
