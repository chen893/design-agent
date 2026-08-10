import { lazy, memo, Suspense } from 'react'

const MarkdownBody = lazy(async () => {
  const module = await import('./MarkdownBody.js')
  return { default: module.MarkdownBody }
})

export const AsyncMarkdownBody = memo(function AsyncMarkdownBody({
  text,
}: {
  text: string
}) {
  return (
    <Suspense
      fallback={(
        <div
          data-slot="text-part-body"
          data-markdown="pending"
          className="whitespace-pre-wrap"
        >
          {text}
        </div>
      )}
    >
      <MarkdownBody text={text} />
    </Suspense>
  )
})
