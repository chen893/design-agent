import { useEffect, useState } from 'react'

/** 运行中每秒刷新的耗时文案；结束后冻结 */
export function useLiveElapsed(
  running: boolean,
  startedAt: number | undefined,
  endedAt: number | undefined,
  durationMs?: number | undefined,
): string | null {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!running || startedAt == null) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [running, startedAt])

  if (durationMs != null && durationMs > 0 && !running) {
    return formatElapsed(durationMs)
  }
  if (startedAt == null) return null
  const end = running ? now : (endedAt ?? now)
  const ms = Math.max(0, end - startedAt)
  // 历史回合不足 1s 不展示；运行中从第 1s 起显示
  if (ms < 1000 && !running) return null
  return formatElapsed(ms)
}

function formatElapsed(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`
  const h = Math.floor(m / 60)
  const rm = m % 60
  return rm > 0 ? `${h}h ${rm}m` : `${h}h`
}
