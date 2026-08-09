import type { AgentTaskKind } from './agent-definitions.js'
import type { AgentRunFailure } from './agent-terminal.js'
import type { HostContractReport } from './host-contract-validate.js'
import { existsSync, lstatSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** Host-owned evidence required before an SDK success can finish a platform run. */
export class HostCompletionGate {
  private readonly requiredProjects = new Set<string>()
  private readonly validatedProjects = new Set<string>()
  private skillInstalled = false

  constructor(
    private readonly taskKind: AgentTaskKind,
    private readonly workspacePath: string,
  ) {}

  recordProjectMutation(projectDir: string): void {
    const target = this.resolveTarget(projectDir)
    const project = this.projectForTarget(target)
    if (!project || target !== project) return
    this.requiredProjects.add(project)
    this.validatedProjects.delete(project)
  }

  recordWorkspaceMutation(targetPath: string): void {
    const project = this.projectForTarget(this.resolveTarget(targetPath))
    if (!project || !this.isKnownHostProject(project)) return
    this.requiredProjects.add(project)
    this.validatedProjects.delete(project)
  }

  recordHostValidation(report: HostContractReport): void {
    const target = this.resolveTarget(report.projectDir)
    const project = this.projectForTarget(target)
    if (!project || target !== project) return
    this.requiredProjects.add(project)
    const allPagesReady = report.ok
      && report.pageCount > 0
      && report.readyPageCount === report.pageCount
    if (allPagesReady) this.validatedProjects.add(project)
    else this.validatedProjects.delete(project)
  }

  recordSkillInstallation(): void {
    this.skillInstalled = true
  }

  completionFailure(): AgentRunFailure | undefined {
    if (this.taskKind === 'skill_authoring') {
      return this.skillInstalled
        ? undefined
        : {
            kind: 'completion_incomplete',
            message: 'Design Skill 尚未完成安装',
            detail: 'The SDK reported success before install_design_skill completed successfully.',
          }
    }
    if (
      this.requiredProjects.size > 0
      && [...this.requiredProjects].every((project) => this.validatedProjects.has(project))
    ) return undefined
    return {
      kind: 'completion_incomplete',
      message: '设计交付尚未通过最终校验',
      detail: 'The SDK reported success without a ready Host Contract validation after the latest workspace mutation.',
    }
  }

  private resolveTarget(targetPath: string): string {
    const workspace = resolve(this.workspacePath)
    return isAbsolute(targetPath)
      ? resolve(targetPath)
      : resolve(workspace, targetPath)
  }

  private projectForTarget(target: string): string | undefined {
    const workspace = resolve(this.workspacePath)
    const rel = relative(workspace, target)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
    return resolve(workspace, rel.split(sep)[0]!)
  }

  private isKnownHostProject(projectDir: string): boolean {
    if (this.requiredProjects.has(projectDir) || this.validatedProjects.has(projectDir)) {
      return true
    }
    const projectName = relative(resolve(this.workspacePath), projectDir)
    const designPath = resolve(projectDir, `${projectName}.design`)
    try {
      return existsSync(designPath)
        && !lstatSync(projectDir).isSymbolicLink()
        && lstatSync(projectDir).isDirectory()
        && !lstatSync(designPath).isSymbolicLink()
        && lstatSync(designPath).isFile()
    } catch {
      return false
    }
  }
}
