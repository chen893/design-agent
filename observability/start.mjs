import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvFile } from 'node:process'

const mode = process.argv[2] ?? 'local'
if (mode !== 'local' && mode !== 'langfuse') {
  console.error('Usage: node observability/start.mjs <local|langfuse>')
  process.exit(2)
}

const repoRoot = resolve(import.meta.dirname, '..')
const composeFile = resolve(import.meta.dirname, 'docker-compose.yml')
const telemetryRoot = resolve(repoRoot, '.data/telemetry')

try {
  loadEnvFile(resolve(repoRoot, '.env'))
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

mkdirSync(telemetryRoot, { recursive: true })

if (mode === 'langfuse') {
  const missing = [
    'LANGFUSE_BASE_URL',
    'LANGFUSE_PUBLIC_KEY',
    'LANGFUSE_SECRET_KEY',
  ].filter((key) => !process.env[key]?.trim())
  if (missing.length > 0) {
    console.error(`Missing Langfuse configuration in .env: ${missing.join(', ')}`)
    process.exit(2)
  }
}

const probe = spawnSync(
  'docker',
  ['info', '--format', '{{.ServerVersion}}'],
  {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  },
)

if (probe.error || probe.status !== 0) {
  const reason = probe.error?.code === 'ETIMEDOUT'
    ? 'Docker engine did not respond within 15 seconds.'
    : probe.stderr.trim() || probe.error?.message || 'Docker engine is unavailable.'
  console.error(reason)
  console.error('Start Docker Desktop and wait until its engine reports Running, then retry.')
  process.exit(1)
}

const collectorConfig = mode === 'langfuse'
  ? 'otel-collector-langfuse.yaml'
  : 'otel-collector.yaml'
const compose = spawnSync(
  'docker',
  ['compose', '-f', composeFile, 'up', '-d'],
  {
    cwd: repoRoot,
    env: {
      ...process.env,
      OTEL_COLLECTOR_CONFIG: collectorConfig,
    },
    stdio: 'inherit',
  },
)

if (compose.error) {
  console.error(compose.error.message)
  process.exit(1)
}
process.exit(compose.status ?? 1)
