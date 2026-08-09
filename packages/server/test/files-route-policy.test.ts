import { describe, expect, it } from 'vitest'
import { UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY } from '../src/workspace-http-policy'

describe('workspace document policy', () => {
  it('keeps Agent-authored HTML in an opaque origin even when opened directly', () => {
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY.split(/\s+/)).toEqual([
      'sandbox',
      'allow-scripts',
      'allow-forms',
      'allow-popups',
    ])
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY).not.toContain('allow-same-origin')
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY).not.toContain('allow-top-navigation')
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY)
      .not.toContain('allow-popups-to-escape-sandbox')
  })
})
