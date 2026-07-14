/**
 * 从工作空间读取项目级 deviceType。
 * 优先 `.design` 的 `config.deviceType`（权威来源），其次 orchestration-summary。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DesignDeviceType } from '@design-agent/shared'

const VALID: DesignDeviceType[] = ['desktop', 'tablet', 'mobile', 'freeSize']

export function normalizeDesignDeviceType(raw: unknown): DesignDeviceType {
  if (typeof raw === 'string' && (VALID as string[]).includes(raw)) {
    return raw as DesignDeviceType
  }
  return 'desktop'
}

/** 扫描 workspace：优先 .design config.deviceType */
export function readProjectDeviceType(workspacePath: string): DesignDeviceType {
  if (!existsSync(workspacePath)) return 'desktop'

  const designFile = findFile(workspacePath, (name) => name.endsWith('.design'))
  if (designFile) {
    try {
      const json = JSON.parse(readFileSync(designFile, 'utf-8')) as {
        config?: { deviceType?: string }
      }
      if (json.config?.deviceType) {
        return normalizeDesignDeviceType(json.config.deviceType)
      }
    } catch {
      // ignore parse errors, try fallback
    }
  }

  const orch = findFile(workspacePath, (name) => name === 'orchestration-summary.json')
  if (orch) {
    try {
      const json = JSON.parse(readFileSync(orch, 'utf-8')) as {
        project?: { deviceType?: string }
        deviceType?: string
      }
      const dt = json.project?.deviceType ?? json.deviceType
      if (dt) return normalizeDesignDeviceType(dt)
    } catch {
      // ignore
    }
  }

  return 'desktop'
}

function findFile(root: string, pred: (name: string) => boolean): string | null {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === '.git' || entry.startsWith('.')) continue
      const full = join(dir, entry)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        stack.push(full)
      } else if (pred(entry)) {
        return full
      }
    }
  }
  return null
}
