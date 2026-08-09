import { loadEnvFile } from 'node:process'
import { resolve } from 'node:path'

try {
  loadEnvFile(resolve(import.meta.dirname, '..', '.env'))
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

const required = [
  'LANGFUSE_BASE_URL',
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
]
const missing = required.filter((key) => !process.env[key]?.trim())
if (missing.length > 0) {
  console.error(`Missing Langfuse configuration in .env: ${missing.join(', ')}`)
  process.exit(2)
}

const config = {
  windowMinutes: positiveNumber(
    'DESIGN_AGENT_LANGFUSE_MONITOR_WINDOW_MINUTES',
    24 * 60,
  ),
  requireData: process.env.DESIGN_AGENT_LANGFUSE_REQUIRE_DATA === 'true',
  maxP95TurnLatencyMs: positiveNumber(
    'DESIGN_AGENT_LANGFUSE_MAX_P95_TURN_LATENCY_MS',
    15 * 60_000,
  ),
  maxCostUsd: positiveNumber(
    'DESIGN_AGENT_LANGFUSE_MAX_COST_USD_PER_WINDOW',
    10,
  ),
}
const baseUrl = process.env.LANGFUSE_BASE_URL.replace(/\/$/, '')
const authorization = `Basic ${Buffer.from(
  `${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`,
).toString('base64')}`
const toTimestamp = new Date()
const fromTimestamp = new Date(
  toTimestamp.getTime() - config.windowMinutes * 60_000,
)

const [turnRows, modelRows] = await Promise.all([
  metrics({
    metrics: [
      { measure: 'count', aggregation: 'count' },
      { measure: 'latency', aggregation: 'p95' },
    ],
    filters: [
      {
        column: 'name',
        operator: '=',
        value: 'execute-design-turn',
        type: 'string',
      },
    ],
  }),
  metrics({
    metrics: [
      { measure: 'totalCost', aggregation: 'sum' },
      { measure: 'totalTokens', aggregation: 'sum' },
    ],
    filters: [
      {
        column: 'providedModelName',
        operator: '=',
        value: 'MiniMax-M3',
        type: 'string',
      },
    ],
  }),
])

const turn = turnRows[0] ?? {}
const model = modelRows[0] ?? {}
const values = {
  turnCount: Number(turn.count_count ?? 0),
  p95TurnLatencyMs: Number(turn.p95_latency ?? 0),
  totalCostUsd: Number(model.sum_totalCost ?? 0),
  totalTokens: Number(model.sum_totalTokens ?? 0),
}
const breaches = []
if (config.requireData && values.turnCount === 0) breaches.push('no_data')
if (values.p95TurnLatencyMs > config.maxP95TurnLatencyMs) {
  breaches.push('p95_turn_latency')
}
if (values.totalCostUsd > config.maxCostUsd) breaches.push('window_cost')

console.log(JSON.stringify({
  status: breaches.length > 0 ? 'ALERT' : values.turnCount === 0 ? 'NO_DATA' : 'OK',
  windowMinutes: config.windowMinutes,
  values,
  thresholds: {
    requireData: config.requireData,
    maxP95TurnLatencyMs: config.maxP95TurnLatencyMs,
    maxCostUsd: config.maxCostUsd,
  },
  breaches,
}, null, 2))

if (breaches.length > 0) process.exit(1)

async function metrics({ metrics: requestedMetrics, filters }) {
  const query = {
    view: 'observations',
    metrics: requestedMetrics,
    dimensions: [],
    filters,
    fromTimestamp: fromTimestamp.toISOString(),
    toTimestamp: toTimestamp.toISOString(),
    config: { row_limit: 10 },
  }
  const url = new URL('/api/public/v2/metrics', baseUrl)
  url.searchParams.set('query', JSON.stringify(query))
  const response = await fetch(url, {
    headers: { authorization },
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Langfuse metrics query failed (${response.status}): ${text.slice(0, 1000)}`)
  }
  return JSON.parse(text).data ?? []
}

function positiveNumber(key, fallback) {
  const value = process.env[key]
  if (value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`${key} must be a positive number`)
    process.exit(2)
  }
  return parsed
}
