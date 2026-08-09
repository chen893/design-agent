import { describe, expect, it } from 'vitest'
import { describeRunStatus } from '../src/features/chat/run-status-presentation'

describe('run status presentation', () => {
  it('distinguishes provider retry from local event-stream reconnect', () => {
    expect(describeRunStatus({
      runStatus: {
        turnId: '00000000-0000-4000-8000-000000000001',
        updatedAt: 2_000,
        status: {
          phase: 'retrying',
          health: 'degraded',
          lastTransportAt: 2_000,
          lastProgressAt: 1_000,
          retry: {
            attempt: 2,
            maxRetries: 10,
            retryAt: 7_000,
            reason: 'connection',
          },
        },
      },
      runtimeConnection: 'connected',
      now: 3_000,
    })).toMatchObject({
      label: '模型连接不稳定',
      detail: '正在进行第 2/10 次重试，约 4 秒后继续',
      tone: 'warning',
    })

    expect(describeRunStatus({
      runStatus: null,
      runtimeConnection: 'reconnecting',
      now: 3_000,
    })).toMatchObject({
      label: '正在重新连接本地服务',
      tone: 'warning',
    })
  })

  it('labels a soft stall without claiming the model is disconnected', () => {
    expect(describeRunStatus({
      runStatus: {
        turnId: '00000000-0000-4000-8000-000000000001',
        updatedAt: 2_000,
        status: {
          phase: 'stalled',
          health: 'stalled',
          lastTransportAt: 2_000,
          lastProgressAt: 1_000,
        },
      },
      runtimeConnection: 'connected',
      now: 4_000,
    })).toMatchObject({
      label: '模型响应较慢',
      detail: '最近生成进展在 3 秒前，仍在监测连接',
      tone: 'warning',
    })
  })
})
