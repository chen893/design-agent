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

function findFiles(root: string, pred: (name: string) => boolean): string[] {
  const results: string[] = []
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
        results.push(full)
      }
    }
  }
  return results
}

/**
 * 读取工作空间内 .design 的 `config.projectName`（Agent 策展的项目名）。
 * 多个项目时取最近修改的 .design；无有效 projectName 返回 undefined。
 */
export function readWorkspaceProjectName(workspacePath: string): string | undefined {
  if (!existsSync(workspacePath)) return undefined
  const designFiles = findFiles(workspacePath, (name) => name.endsWith('.design'))
  if (designFiles.length === 0) return undefined

  // 最近修改优先：多项目工作空间以最新产出为准
  designFiles.sort((a, b) => {
    try {
      return statSync(b).mtimeMs - statSync(a).mtimeMs
    } catch {
      return 0
    }
  })

  for (const file of designFiles) {
    try {
      const json = JSON.parse(readFileSync(file, 'utf-8')) as {
        config?: { projectName?: unknown }
      }
      const name = json.config?.projectName
      if (typeof name === 'string' && name.trim()) return name.trim()
    } catch {
      // 忽略损坏文件，尝试下一个
    }
  }
  return undefined
}
