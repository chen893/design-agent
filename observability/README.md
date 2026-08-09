# Local observability stack

The Collector is the only telemetry endpoint used by Server and Claude CLI.
Its default configuration writes traces, logs, and metrics to bounded rotating
files under `.data/telemetry/`. The Langfuse configuration also exports traces
through OTLP HTTP while retaining the local copy.

```bash
pnpm observability:up
pnpm observability:up:langfuse
pnpm observability:configure:langfuse
pnpm observability:check:langfuse
pnpm observability:logs
pnpm observability:down
```

The start commands load the ignored root `.env`, create `.data/telemetry/`,
and verify that the Docker engine responds before invoking Compose. A Docker
Desktop window being open is not sufficient; wait until its engine status is
Running. The preflight fails after 15 seconds instead of leaving the Collector
indefinitely in `Starting`.

`observability:up:langfuse` requires `LANGFUSE_BASE_URL`,
`LANGFUSE_PUBLIC_KEY`, and `LANGFUSE_SECRET_KEY` in the ignored root `.env`.
The credentials are passed only to the Collector. They are removed from the
Claude CLI child environment.

`observability:configure:langfuse` is idempotent. It configures the current
MiniMax-M3 token prices and pricing tiers, then creates or reconciles the
`Design Agent Operations` dashboard and its six widgets. Add `-- --trace
<trace-id>` to print a content-free cost summary and operator links.

`observability:check:langfuse` queries Metrics API v2 without reading prompt or
response content. It checks root Turn volume, p95 latency, MiniMax token usage,
and cost for the configured window. Its window and thresholds are controlled by
the `DESIGN_AGENT_LANGFUSE_*` variables documented in `.env.example`; it exits
non-zero when a threshold is breached.

The application exports telemetry only when
`DESIGN_AGENT_OBSERVABILITY_ENABLED=true`. Prompt text, assistant responses,
tool details, tool content, and raw API bodies remain disabled. The Collector
also deletes known content-bearing attributes before storage or export.
After a Claude Agent SDK/CLI or Collector upgrade, run a real canary Turn and
inspect the emitted OTLP attributes. Environment variable names and documented
attribute names alone are not sufficient privacy evidence.

## Verification

```bash
curl -fsS http://127.0.0.1:13133/
docker compose -f observability/docker-compose.yml ps
docker compose -f observability/docker-compose.yml logs --tail=100 collector
ls -lh .data/telemetry
```

After one Agent Turn, the local directory should contain `traces.json`,
`logs.json`, and `metrics.json`. A Server root span is named
`execute-design-turn`; its trace ID and root span ID are also stored on the
SQLite Turn. Claude CLI diagnostics and telemetry export failures use the same
IDs in `run_diagnostics`.

## Failure behavior

Collector or Langfuse failure must not fail an Agent Turn. The Server records
a bounded internal `telemetry/export_error` diagnostic, and Claude CLI exporter
errors arrive through its bounded stderr diagnostic. Neither is sent through
the browser-safe event stream. Provider generation state, browser SSE state,
and telemetry export health remain separate signals.

The Langfuse exporter uses OTLP HTTP/protobuf, Basic Auth, ingestion v4, a
persistent queue, and bounded retry. Logs and metrics stay local; they are not
sent to the Langfuse trace endpoint. See
`docs/agent-observability-phase2-phase3-validation.md` for current validation
evidence and `docs/agent-observability-phase3-operations.md` for model pricing,
dashboard, monitoring, sampling, and retention operations.
