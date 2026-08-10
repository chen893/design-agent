import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { cn } from '../src/shared/lib/cn.js'
import { Button } from '../src/shared/ui/button.js'
import { Switch } from '../src/shared/ui/switch.js'

describe('shared UI primitives', () => {
  it('merges conflicting utility classes predictably', () => {
    expect(cn('px-2 text-xs', false, 'px-4')).toBe('text-xs px-4')
  })

  it('renders button variants through one typed primitive', () => {
    const markup = renderToStaticMarkup(
      <Button variant="destructive" size="large" disabled>
        删除
      </Button>,
    )

    expect(markup).toContain('data-slot="button"')
    expect(markup).toContain('bg-[var(--color-state-danger-fg)]')
    expect(markup).toContain('h-9')
    expect(markup).toContain('disabled=""')
  })

  it('supports shadcn-style composition without nesting buttons', () => {
    const markup = renderToStaticMarkup(
      <Button asChild variant="outline">
        <a href="/docs">文档</a>
      </Button>,
    )

    expect(markup.startsWith('<a ')).toBe(true)
    expect(markup).not.toContain('<button')
  })

  it('renders an accessible controlled switch', () => {
    const markup = renderToStaticMarkup(
      <Switch checked aria-label="始终启用思考" />,
    )

    expect(markup).toContain('role="switch"')
    expect(markup).toContain('aria-checked="true"')
    expect(markup).toContain('data-state="checked"')
    expect(markup).toContain('aria-label="始终启用思考"')
  })
})
