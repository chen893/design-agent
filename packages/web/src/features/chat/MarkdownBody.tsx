import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Components } from 'react-markdown'

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  // Avoid nesting <pre><pre> — react-markdown wraps fenced code in pre>code
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const isBlock = Boolean(className) || String(children).includes('\n')
    if (!isBlock) {
      return <code data-slot="md-inline-code">{children}</code>
    }
    return (
      <pre data-slot="md-code-block">
        <code className={className}>{children}</code>
      </pre>
    )
  },
}

/** Assistant text：GFM markdown，安静排版（标题/列表/代码块） */
export function MarkdownBody({ text }: { text: string }) {
  return (
    <div data-slot="text-part-body" data-markdown="true">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
