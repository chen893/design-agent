import { describe, expect, it } from 'vitest'
import { HostCompletionGate } from '../src/host-completion.js'

function report(projectDir: string, readyPageCount: number, pageCount = 1) {
  return {
    ok: true,
    projectDir,
    pageCount,
    readyPageCount,
    issues: [],
  }
}

describe('HostCompletionGate', () => {
  it('requires every touched design project to be ready after its latest mutation', () => {
    const gate = new HostCompletionGate('design', '/workspace')
    gate.recordProjectMutation('/workspace/alpha')
    gate.recordProjectMutation('/workspace/beta')

    gate.recordHostValidation(report('/workspace/alpha', 1))
    expect(gate.completionFailure()?.kind).toBe('completion_incomplete')

    gate.recordHostValidation(report('/workspace/beta', 1))
    expect(gate.completionFailure()).toBeUndefined()

    gate.recordWorkspaceMutation('/workspace/alpha/styles.css')
    expect(gate.completionFailure()?.kind).toBe('completion_incomplete')
  })

  it('does not mistake a workspace-root file for a design project', () => {
    const gate = new HostCompletionGate('design', '/workspace')
    gate.recordProjectMutation('/workspace/alpha')
    gate.recordHostValidation(report('/workspace/alpha', 1))

    gate.recordWorkspaceMutation('/workspace/notes.md')

    expect(gate.completionFailure()).toBeUndefined()
  })

  it('does not accept a structurally valid project with unfinished pages', () => {
    const gate = new HostCompletionGate('design', '/workspace')
    gate.recordHostValidation(report('/workspace/project', 0))

    expect(gate.completionFailure()?.kind).toBe('completion_incomplete')
  })

  it('accepts relative project roots but ignores nested validation reports', () => {
    const gate = new HostCompletionGate('design', '/workspace')
    gate.recordProjectMutation('project')
    gate.recordHostValidation(report('/workspace/project/pages', 1))
    expect(gate.completionFailure()?.kind).toBe('completion_incomplete')

    gate.recordHostValidation(report('/workspace/project', 1))
    expect(gate.completionFailure()).toBeUndefined()
  })

  it('requires skill authoring to complete an installation', () => {
    const gate = new HostCompletionGate('skill_authoring', '/workspace')
    expect(gate.completionFailure()?.kind).toBe('completion_incomplete')

    gate.recordSkillInstallation()
    expect(gate.completionFailure()).toBeUndefined()
  })
})
