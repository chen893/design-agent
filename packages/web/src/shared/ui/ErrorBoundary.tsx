import { Component, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  error?: Error
}

/**
 * 全局错误边界：捕获子组件渲染异常，避免白屏。
 * 提供刷新与返回首页操作。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: { componentStack: string }) {
    console.error('ErrorBoundary caught:', error, info)
  }

  handleReload = () => {
    window.location.reload()
  }

  handleGoHome = () => {
    window.location.href = window.location.pathname
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[var(--color-bg-base)] p-6 text-center">
        <div className="text-2xl font-semibold text-[var(--color-text-base)]">页面出错了</div>
        <div className="max-w-md text-[13px] text-[var(--color-text-faint)]">
          应用遇到意外错误。可以刷新页面重试，或返回首页重新开始。
        </div>
        {this.state.error?.message && (
          <pre className="max-w-md overflow-auto rounded-lg bg-[var(--color-bg-deep)] p-3 text-left text-[12px] text-[var(--color-text-muted)]">
            {this.state.error.message.slice(0, 300)}
          </pre>
        )}
        <div className="flex gap-2">
          <button
            onClick={this.handleReload}
            data-component="button"
            data-variant="accent"
            data-size="large"
            className="rounded-[var(--radius-lg)] px-4 py-2 text-[13px] font-medium transition-colors"
          >
            刷新页面
          </button>
          <button
            onClick={this.handleGoHome}
            data-component="button"
            data-variant="neutral"
            data-size="large"
            className="rounded-[var(--radius-lg)] px-4 py-2 text-[13px] font-medium transition-colors"
          >
            返回首页
          </button>
        </div>
      </div>
    )
  }
}
