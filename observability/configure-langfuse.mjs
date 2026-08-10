import { loadEnvFile } from 'node:process'
import { resolve } from 'node:path'

const MODEL_NAME = 'MiniMax-M3'
const MODEL_MATCH_PATTERN = '(?i)^(MiniMax-M3)$'
const STANDARD_PRICES = {
  input: 0.0000003,
  input_cached_tokens: 0.00000006,
  input_cache_creation: 0.0000003,
  output: 0.0000012,
}
const LARGE_CONTEXT_PRICES = {
  input: 0.0000006,
  input_cached_tokens: 0.00000012,
  input_cache_creation: 0.0000006,
  output: 0.0000024,
}
const DASHBOARD_NAME = 'Design Agent Operations'
const ROOT_TURN_FILTER = {
  column: 'name',
  operator: '=',
  type: 'string',
  value: 'execute-design-turn',
}
const MODEL_FILTER = {
  column: 'providedModelName',
  operator: '=',
  type: 'string',
  value: MODEL_NAME,
}
const DASHBOARD_WIDGETS = [
  {
    key: 'turn-volume',
    name: 'Design Agent - Turn volume',
    description: 'Count of Server-owned Design Agent root turns.',
    view: 'observations',
    dimensions: [],
    metrics: [{ measure: 'count', agg: 'count' }],
    filters: [ROOT_TURN_FILTER],
    chartType: 'NUMBER',
    chartConfig: {},
  },
  {
    key: 'turn-latency-p95',
    name: 'Design Agent - Turn latency p95',
    description: 'End-to-end p95 latency of Server-owned root turns.',
    view: 'observations',
    dimensions: [],
    metrics: [{ measure: 'latency', agg: 'p95' }],
    filters: [ROOT_TURN_FILTER],
    chartType: 'NUMBER',
    chartConfig: {},
  },
  {
    key: 'model-cost',
    name: 'Design Agent - MiniMax cost',
    description: 'Calculated MiniMax-M3 cost using the project model definition.',
    view: 'observations',
    dimensions: [{ field: 'providedModelName' }],
    metrics: [{ measure: 'totalCost', agg: 'sum' }],
    filters: [MODEL_FILTER],
    chartType: 'HORIZONTAL_BAR',
    chartConfig: { row_limit: 10, show_value_labels: true },
  },
  {
    key: 'model-tokens',
    name: 'Design Agent - MiniMax tokens',
    description: 'Total MiniMax-M3 tokens, including normalized cache usage.',
    view: 'observations',
    dimensions: [{ field: 'providedModelName' }],
    metrics: [{ measure: 'totalTokens', agg: 'sum' }],
    filters: [MODEL_FILTER],
    chartType: 'HORIZONTAL_BAR',
    chartConfig: { row_limit: 10, show_value_labels: true },
  },
  {
    key: 'model-request-trend',
    name: 'Design Agent - Model request trend',
    description: 'Model generation request volume over time.',
    view: 'observations',
    dimensions: [{ field: 'providedModelName' }],
    metrics: [{ measure: 'count', agg: 'count' }],
    filters: [MODEL_FILTER],
    chartType: 'BAR_TIME_SERIES',
    chartConfig: {},
  },
  {
    key: 'model-latency-p95',
    name: 'Design Agent - Model latency p95',
    description: 'p95 latency of MiniMax-M3 generation observations.',
    view: 'observations',
    dimensions: [{ field: 'providedModelName' }],
    metrics: [{ measure: 'latency', agg: 'p95' }],
    filters: [MODEL_FILTER],
    chartType: 'HORIZONTAL_BAR',
    chartConfig: { row_limit: 10, show_value_labels: true },
  },
]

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

const baseUrl = process.env.LANGFUSE_BASE_URL.replace(/\/$/, '')
const authorization = `Basic ${Buffer.from(
  `${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`,
).toString('base64')}`

const expectedModel = {
  modelName: MODEL_NAME,
  matchPattern: MODEL_MATCH_PATTERN,
  unit: 'TOKENS',
  pricingTiers: [
    {
      name: 'Standard',
      isDefault: true,
      priority: 0,
      conditions: [],
      prices: STANDARD_PRICES,
    },
    {
      name: 'Large Context',
      isDefault: false,
      priority: 1,
      conditions: [
        {
          usageDetailPattern: '(input|cached|cache)',
          operator: 'gt',
          value: 512000,
          caseSensitive: false,
        },
      ],
      prices: LARGE_CONTEXT_PRICES,
    },
  ],
}

const projects = await api('/api/public/projects')
const project = Array.isArray(projects.data) ? projects.data[0] : undefined
const models = await listModels()
let model = models.find((candidate) => (
  candidate.modelName === MODEL_NAME
  && candidate.matchPattern === MODEL_MATCH_PATTERN
))

if (!model) {
  model = await api('/api/public/models', {
    method: 'POST',
    body: JSON.stringify(expectedModel),
  })
  console.log(`Created Langfuse model ${MODEL_NAME} (${model.id})`)
} else {
  verifyModel(model)
  console.log(`Verified Langfuse model ${MODEL_NAME} (${model.id})`)
}

const widgets = await ensureDashboardWidgets()
const dashboard = await ensureDashboard(widgets)

if (project?.id) console.log(`Langfuse project: ${project.id}`)
if (project?.id) {
  console.log(`Dashboard: ${baseUrl}/project/${project.id}/dashboards/${dashboard.id}`)
}

const traceArgument = process.argv.indexOf('--trace')
if (traceArgument >= 0) {
  const traceId = process.argv[traceArgument + 1]
  if (!/^[a-f0-9]{32}$/i.test(traceId ?? '')) {
    console.error('Expected a 32-hex trace ID after --trace')
    process.exit(2)
  }
  if (!project?.id) {
    console.error('Langfuse project ID is unavailable')
    process.exit(1)
  }
  const trace = await api(`/api/public/traces/${traceId}`)
  const generations = (trace.observations ?? []).filter((observation) => (
    observation.type === 'GENERATION'
  ))
  console.log(`Trace generations: ${generations.length}`)
  console.log(`Trace calculated cost: ${trace.totalCost ?? 0}`)
  console.log(`Trace: ${baseUrl}/project/${project.id}/traces/${traceId}`)
}

async function listModels() {
  const models = []
  for (let page = 1; ; page += 1) {
    const response = await api(`/api/public/models?limit=100&page=${page}`)
    models.push(...response.data)
    if (page >= response.meta.totalPages) return models
  }
}

async function api(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Langfuse ${init.method ?? 'GET'} ${path} failed (${response.status}): ${text.slice(0, 1000)}`)
  }
  return text ? JSON.parse(text) : undefined
}

async function ensureDashboardWidgets() {
  const response = await api('/api/public/unstable/dashboard-widgets?limit=100&page=1')
  const existing = response.data ?? []
  const result = []
  for (const desired of DASHBOARD_WIDGETS) {
    const current = existing.find((widget) => widget.name === desired.name)
    const body = withoutKey(desired)
    if (!current) {
      const created = await api('/api/public/unstable/dashboard-widgets', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      console.log(`Created dashboard widget ${desired.name} (${created.id})`)
      result.push({ ...desired, id: created.id })
      continue
    }
    if (!widgetMatches(current, body)) {
      const updated = await api(`/api/public/unstable/dashboard-widgets/${current.id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      })
      console.log(`Updated dashboard widget ${desired.name} (${updated.id})`)
    }
    result.push({ ...desired, id: current.id })
  }
  return result
}

async function ensureDashboard(widgets) {
  const definition = {
    widgets: widgets.map((widget, index) => ({
      type: 'widget',
      id: `design-agent-${widget.key}`,
      widgetId: widget.id,
      x: index % 2 === 0 ? 0 : 6,
      y: Math.floor(index / 2) * 6,
      width: 6,
      height: 6,
    })),
  }
  const desired = {
    name: DASHBOARD_NAME,
    description: 'Operational health, latency, token usage, and MiniMax-M3 cost for Design Agent turns.',
    definition,
    filters: [],
  }
  const response = await api('/api/public/unstable/dashboards?limit=100&page=1')
  const current = response.data?.find((dashboard) => dashboard.name === DASHBOARD_NAME)
  if (!current) {
    const created = await api('/api/public/unstable/dashboards', {
      method: 'POST',
      body: JSON.stringify(desired),
    })
    console.log(`Created dashboard ${DASHBOARD_NAME} (${created.id})`)
    return created
  }
  if (!dashboardMatches(current, desired)) {
    const updated = await api(`/api/public/unstable/dashboards/${current.id}`, {
      method: 'PATCH',
      body: JSON.stringify(desired),
    })
    console.log(`Updated dashboard ${DASHBOARD_NAME} (${updated.id})`)
    return updated
  }
  console.log(`Verified dashboard ${DASHBOARD_NAME} (${current.id})`)
  return current
}

function verifyModel(actual) {
  if (actual.isLangfuseManaged) {
    throw new Error(`${MODEL_NAME} unexpectedly resolves to a Langfuse-managed model`)
  }
  const expectedTiers = expectedModel.pricingTiers
  for (const expectedTier of expectedTiers) {
    const actualTier = actual.pricingTiers?.find((tier) => tier.name === expectedTier.name)
    if (!actualTier) throw new Error(`${MODEL_NAME} is missing pricing tier ${expectedTier.name}`)
    for (const [usageType, price] of Object.entries(expectedTier.prices)) {
      if (actualTier.prices?.[usageType] !== price) {
        throw new Error(`${MODEL_NAME} ${expectedTier.name} price mismatch for ${usageType}`)
      }
    }
  }
}

function withoutKey(widget) {
  const body = { ...widget }
  delete body.key
  return body
}

function widgetMatches(actual, expected) {
  return actual.name === expected.name
    && actual.description === expected.description
    && actual.view === expected.view
    && stableStringify(actual.dimensions) === stableStringify(expected.dimensions)
    && stableStringify(actual.metrics) === stableStringify(expected.metrics)
    && stableStringify(actual.filters) === stableStringify(expected.filters)
    && actual.chartType === expected.chartType
    && Object.entries(expected.chartConfig).every(([key, value]) => (
      actual.chartConfig?.[key] === value
    ))
}

function dashboardMatches(actual, expected) {
  return actual.name === expected.name
    && actual.description === expected.description
    && stableStringify(actual.definition) === stableStringify(expected.definition)
    && stableStringify(actual.filters) === stableStringify(expected.filters)
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${stableStringify(value[key])}`
    )).join(',')}}`
  }
  return JSON.stringify(value)
}
