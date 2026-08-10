import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { api } from '../shared/api/client.js'
import { errorToastMessage } from '../shared/lib/errors.js'
import { startRetriableLoad } from '../shared/lib/retry.js'
import { getMockData } from '../features/chat/fixtures/mock-data.js'
import { addedUserDesignSkills } from '../features/skills/designSkillSelection.js'
import type { ChatSession, DesignLibrary, DesignSkillInfo } from '../types.js'
import type { ToastShow } from './session-workspace-types.js'
import { isTransientInitialLoadFailure } from './initial-load-retry.js'

interface DesignResourcesOptions {
  isDemo: boolean
  currentSession: ChatSession | null
  currentSessionIdRef: MutableRefObject<string | null>
  sessionLoadGenRef: MutableRefObject<number>
  setCurrentSession: Dispatch<SetStateAction<ChatSession | null>>
  setSessions: Dispatch<SetStateAction<ChatSession[]>>
  showToast: ToastShow
}

export function useDesignResources(options: DesignResourcesOptions) {
  const {
    isDemo,
    currentSession,
    currentSessionIdRef,
    sessionLoadGenRef,
    setCurrentSession,
    setSessions,
    showToast,
  } = options
  const [libraries, setLibraries] = useState<DesignLibrary[]>([])
  const [selectedLibrary, setSelectedLibrary] = useState<string | undefined>()
  const [designSkills, setDesignSkills] = useState<DesignSkillInfo[]>([])
  const [selectedDesignSkill, setSelectedDesignSkill] = useState<string | undefined>()
  const expectNewDesignSkillRef = useRef(false)
  const knownDesignSkillIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (isDemo) {
      setLibraries(getMockData().libraries)
      return
    }
    const cancelLoads = [
      startRetriableLoad({
        operation: () => api.listDesignLibraries(),
        onSuccess: setLibraries,
        onFirstFailure: error => {
          showToast('error', errorToastMessage(error, '加载设计系统失败'))
        },
        shouldRetry: isTransientInitialLoadFailure,
      }),
      startRetriableLoad({
        operation: () => api.listDesignSkills(),
        onSuccess: list => {
          setDesignSkills(list)
          knownDesignSkillIdsRef.current = new Set(list.map(skill => skill.id))
        },
        onFirstFailure: error => {
          showToast('error', errorToastMessage(error, '加载设计 Skill 失败'))
        },
        shouldRetry: isTransientInitialLoadFailure,
      }),
    ]
    return () => {
      for (const cancel of cancelLoads) cancel()
    }
  }, [isDemo, showToast])

  useEffect(() => {
    setSelectedLibrary(currentSession?.designLibrary)
    setSelectedDesignSkill(currentSession?.designSkillId)
  }, [
    currentSession?.designLibrary,
    currentSession?.designSkillId,
    currentSession?.id,
  ])

  const handleSelectLibrary = useCallback(async (id: string | undefined) => {
    setSelectedLibrary(id)
    if (!currentSession || isDemo) return
    const sessionId = currentSession.id
    try {
      const updated = await api.updateSession(sessionId, { designLibrary: id ?? null })
      setCurrentSession(previous => previous?.id === updated.id ? updated : previous)
      setSessions(previous => previous.map(session => session.id === updated.id ? updated : session))
    } catch (error) {
      if (currentSessionIdRef.current === sessionId) {
        showToast('error', errorToastMessage(error, '保存设计系统失败'))
      }
    }
  }, [currentSession, currentSessionIdRef, isDemo, setCurrentSession, setSessions, showToast])

  const handleSelectDesignSkill = useCallback(async (id: string | undefined) => {
    setSelectedDesignSkill(id)
    if (!currentSession || isDemo) return
    const sessionId = currentSession.id
    try {
      const updated = await api.updateSession(sessionId, { designSkillId: id ?? null })
      setCurrentSession(previous => previous?.id === updated.id ? updated : previous)
      setSessions(previous => previous.map(session => session.id === updated.id ? updated : session))
    } catch (error) {
      if (currentSessionIdRef.current === sessionId) {
        showToast('error', errorToastMessage(error, '保存设计 Skill 失败'))
      }
    }
  }, [currentSession, currentSessionIdRef, isDemo, setCurrentSession, setSessions, showToast])

  const refreshDesignSkills = useCallback(async () => {
    try {
      const list = await api.listDesignSkills()
      setDesignSkills(list)
      knownDesignSkillIdsRef.current = new Set(list.map(skill => skill.id))
    } catch (error) {
      showToast('error', errorToastMessage(error, '刷新设计 Skill 失败'))
    }
  }, [showToast])

  const beginDesignSkillAuthoring = useCallback(() => {
    knownDesignSkillIdsRef.current = new Set(designSkills.map(skill => skill.id))
    expectNewDesignSkillRef.current = true
  }, [designSkills])

  const cancelDesignSkillAuthoring = useCallback(() => {
    expectNewDesignSkillRef.current = false
  }, [])

  const reconcileAuthoredDesignSkill = useCallback((input: {
    outcome: 'ok' | 'aborted' | 'error'
    continued: boolean
    finishGeneration: number
    finishSessionId: string | null
  }) => {
    if (input.continued || !expectNewDesignSkillRef.current) return
    void (async () => {
      try {
        const list = await api.listDesignSkills()
        setDesignSkills(list)
        if (!expectNewDesignSkillRef.current) {
          knownDesignSkillIdsRef.current = new Set(list.map(skill => skill.id))
          return
        }
        expectNewDesignSkillRef.current = false
        const added = addedUserDesignSkills(list, knownDesignSkillIdsRef.current)
        knownDesignSkillIdsRef.current = new Set(list.map(skill => skill.id))
        if (added.length === 0 || input.outcome !== 'ok') return
        const selected = added[added.length - 1]!
        if (
          sessionLoadGenRef.current !== input.finishGeneration
          || currentSessionIdRef.current !== input.finishSessionId
        ) return
        setSelectedDesignSkill(selected.id)
        if (currentSession && !isDemo) {
          try {
            const updated = await api.updateSession(currentSession.id, {
              designSkillId: selected.id,
            })
            setCurrentSession(previous => previous?.id === updated.id ? updated : previous)
            setSessions(previous => previous.map(
              session => session.id === updated.id ? updated : session,
            ))
          } catch (error) {
            if (currentSessionIdRef.current === input.finishSessionId) {
              showToast('error', errorToastMessage(error, '自动选用 Design Skill 失败'))
            }
          }
        }
        if (currentSessionIdRef.current === input.finishSessionId) {
          showToast('success', `已安装「${selected.label || selected.name}」，已为你选用`)
        }
      } catch (error) {
        expectNewDesignSkillRef.current = false
        if (currentSessionIdRef.current === input.finishSessionId) {
          showToast('error', errorToastMessage(error, '刷新 Design Skill 失败'))
        }
      }
    })()
  }, [
    currentSession,
    currentSessionIdRef,
    isDemo,
    sessionLoadGenRef,
    setCurrentSession,
    setSessions,
    showToast,
  ])

  const clearSelectedResources = useCallback(() => {
    setSelectedLibrary(undefined)
    setSelectedDesignSkill(undefined)
  }, [])

  return {
    libraries,
    selectedLibrary,
    setSelectedLibrary: handleSelectLibrary,
    designSkills,
    selectedDesignSkill,
    setSelectedDesignSkill: handleSelectDesignSkill,
    refreshDesignSkills,
    beginDesignSkillAuthoring,
    cancelDesignSkillAuthoring,
    reconcileAuthoredDesignSkill,
    clearSelectedResources,
  }
}
