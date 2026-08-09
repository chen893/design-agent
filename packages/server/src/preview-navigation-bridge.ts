import {
  PREVIEW_NAVIGATION_ACK_TIMEOUT_MS,
  PREVIEW_NAVIGATION_ACK_TYPE,
  PREVIEW_NAVIGATION_MESSAGE_TYPE,
  type PreviewNavigationMessage,
} from '@design-agent/shared'

const IFRAME_FETCH_DESTINATION = 'iframe'

export function isIframeDocumentRequest(fetchDestination: string | undefined): boolean {
  return fetchDestination?.trim().toLowerCase() === IFRAME_FETCH_DESTINATION
}

export function injectPreviewNavigationBridge(
  html: Buffer,
  message: Omit<PreviewNavigationMessage, 'type' | 'requestId' | 'href'>,
): Buffer {
  const payload = JSON.stringify({
    type: PREVIEW_NAVIGATION_MESSAGE_TYPE,
    ...message,
  }).replaceAll('<', '\\u003c')
  const ackType = JSON.stringify(PREVIEW_NAVIGATION_ACK_TYPE)
  const bridge = `<script>(()=>{
    const base=${payload};
    const pending=new Map();
    let sequence=0;
    window.addEventListener('message',(event)=>{
      const data=event.data;
      if(event.source!==window.parent||!data||data.type!==${ackType}||typeof data.requestId!=='string'||typeof data.handled!=='boolean')return;
      const fallback=pending.get(data.requestId);
      if(!fallback)return;
      pending.delete(data.requestId);
      clearTimeout(fallback.timer);
      if(!data.handled)window.location.href=fallback.href
    });
    document.addEventListener('click',(event)=>{
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      const target=event.target instanceof Element?event.target.closest('a[href]'):null;
      if(!target||target.hasAttribute('download'))return;
      const targetName=(target.getAttribute('target')||'').toLowerCase();
      if(targetName&&targetName!=='_self')return;
      const href=(target.getAttribute('href')||'').trim();
      if(!href||href.startsWith('#')||href.startsWith('?')||/^(?:[a-z][a-z0-9+.-]*:|\\/\\/)/i.test(href))return;
      event.preventDefault();
      const requestId=Date.now().toString(36)+'-'+(++sequence).toString(36);
      const resolvedHref=target.href;
      const timer=setTimeout(()=>{
        if(!pending.delete(requestId))return;
        window.location.href=resolvedHref
      },${PREVIEW_NAVIGATION_ACK_TIMEOUT_MS});
      pending.set(requestId,{href:resolvedHref,timer});
      window.parent.postMessage({...base,requestId,href},'*')
    },true)
  })()</script>`
  const source = html.toString('utf8')
  const head = /<head\b[^>]*>/i
  const output = head.test(source)
    ? source.replace(head, (tag) => `${tag}${bridge}`)
    : `${bridge}${source}`
  return Buffer.from(output, 'utf8')
}
