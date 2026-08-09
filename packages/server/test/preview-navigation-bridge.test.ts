import { describe, expect, it } from 'vitest'
import {
  injectPreviewNavigationBridge,
  isIframeDocumentRequest,
} from '../src/preview-navigation-bridge'

const REVISION = 'a'.repeat(64)
const FRAME_ID = '00000000-0000-4000-8000-000000000001'

describe('preview navigation bridge', () => {
  it('only classifies iframe document requests as preview documents', () => {
    expect(isIframeDocumentRequest('iframe')).toBe(true)
    expect(isIframeDocumentRequest(' IFRAME ')).toBe(true)
    expect(isIframeDocumentRequest('document')).toBe(false)
    expect(isIframeDocumentRequest(undefined)).toBe(false)
  })

  it('injects a bounded navigation message without changing the authored body', () => {
    const html = Buffer.from('<!doctype html><html><head><title>Home</title></head><body>Draft</body></html>')
    const output = injectPreviewNavigationBridge(html, {
      frameId: FRAME_ID,
      revision: REVISION,
    }).toString('utf8')

    expect(output).toContain('design-agent.preview-navigation')
    expect(output).toContain(`\"revision\":\"${REVISION}\"`)
    expect(output).toContain(`\"frameId\":\"${FRAME_ID}\"`)
    expect(output).toContain("closest('a[href]')")
    expect(output).toContain('event.preventDefault()')
    expect(output).toContain('event.button!==0')
    expect(output).toContain('design-agent.preview-navigation-ack')
    expect(output).toContain('<body>Draft</body>')
  })

  it('keeps authored markup outside the injected protocol script', () => {
    const output = injectPreviewNavigationBridge(Buffer.from('<main>Draft</main>'), {
      frameId: FRAME_ID,
      revision: REVISION,
    }).toString('utf8')

    expect(output).not.toContain('</script><script>alert(1)</script>')
    expect(output).toContain('<main>Draft</main>')
  })
})
