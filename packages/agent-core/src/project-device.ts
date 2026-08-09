/**
 * 从工作空间读取项目级 deviceType。
 * `.design` 的 `config.deviceType` 是唯一权威来源。
 */
import type { DesignDeviceType } from '@design-agent/shared'
import { discoverWorkspaceDesignProjects } from './workspace-projects.js'

const VALID: DesignDeviceType[] = ['desktop', 'tablet', 'mobile', 'freeSize']

export function normalizeDesignDeviceType(raw: unknown): DesignDeviceType {
  if (typeof raw === 'string' && (VALID as string[]).includes(raw)) {
    return raw as DesignDeviceType
  }
  return 'desktop'
}

/** 扫描 workspace：优先 .design config.deviceType */
export function readProjectDeviceType(workspacePath: string): DesignDeviceType {
  const latest = discoverWorkspaceDesignProjects(workspacePath)
    .filter((project) => project.deviceType)
    .sort((a, b) => b.modifiedAt - a.modifiedAt)[0]
  return normalizeDesignDeviceType(latest?.deviceType)
}

/**
 * 读取工作空间内 .design 的 `config.projectName`（Agent 策展的项目名）。
 * 多个项目时取最近修改的 .design；无有效 projectName 返回 undefined。
 */
export function readWorkspaceProjectName(workspacePath: string): string | undefined {
  const latest = discoverWorkspaceDesignProjects(workspacePath)
    .filter((project) => project.projectName?.trim())
    .sort((a, b) => b.modifiedAt - a.modifiedAt)[0]
  return latest?.projectName?.trim() || undefined
}
