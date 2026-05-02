# Mission-Critical Incident Management System

This repository contains a resilient Incident Management System for the Zeotap Infrastructure / SRE Intern assignment. It includes an async ingestion backend, file-backed persistence layers that model the required storage separation, and a responsive dashboard for incident triage and RCA closure.

## Architecture

```mermaid
flowchart LR
  Producer[Signals: APIs, MCP Hosts, Caches, Queues, RDBMS, NoSQL] --> RateLimiter[Token Bucket Rate Limiter]
  RateLimiter --> Queue[Bounded Async In-Memory Queue]
  Queue --> Worker[Batch Worker]
  Worker --> Debounce[10s Component Debouncer]
  Debounce --> Raw[(Raw Signal Data Lake JSONL)]
  Debounce --> Truth[(Work Items and RCA Source of Truth)]
  Debounce --> Agg[(Timeseries Aggregations)]
  Truth --> Cache[Real-time Dashboard Cache]
  Cache --> API[Incident APIs]
  Raw --> API
  API --> UI[Frontend Dashboard]
  UI --> RCA[RCA Form and State Workflow]
```

## Tech Stack

- Backend: Node.js HTTP server using async event-loop processing and `node:test`.
- Frontend: Static dashboard served by a small Node.js server with an API proxy.
- Packaging: Docker Compose with separate `/backend` and `/frontend` services.
- Persistence model:
  - `raw-signals.jsonl`: append-only high-volume data lake / audit log.
  - `work-items.json`: transactional source of truth for work item state.
  - `rcas.json`: transactional RCA records.
  - `aggregations.jsonl`: minute-level timeseries aggregation sink.
  - In-memory dashboard cache: hot path for active incident feed.

The storage is intentionally dependency-light so reviewers can run the assignment quickly. The README maps the files to the production equivalents: object/log store, relational source of truth, NoSQL raw signal index, timeseries DB, and cache.

## Run With Docker Compose

```bash
docker compose up --build
```

Then open:

- Dashboard: <http://localhost:5173>
- Backend health: <http://localhost:8080/health>

The frontend has a **Simulate Failure** button that sends a burst of RDBMS and MCP signals.

## Run Locally Without Docker

Node.js 20+ is enough; no npm packages are required.

```bash
node backend/src/server.js
```

In another terminal:

```bash
node frontend/server.js
```

Open <http://localhost:5173>.

## Replay Sample Data

```bash
node backend/scripts/replay-sample.js
```

You can also inspect [sample-data/failure-event.json](sample-data/failure-event.json), which models an RDBMS outage followed by MCP degradation.

## API Reference

### Ingest Signals

```bash
curl -X POST http://localhost:8080/api/signals \
  -H "content-type: application/json" \
  -d '{"signals":[{"componentId":"RDBMS_PRIMARY_01","componentType":"RDBMS","message":"Connection pool exhausted"}]}'
```

Returns `202 Accepted` after the signals are placed on the bounded queue.

### Incidents

- `GET /api/incidents`: active incidents sorted by severity.
- `GET /api/incidents/:id`: incident detail, RCA, and linked raw signals.
- `POST /api/incidents/:id/state`: transition through `OPEN -> INVESTIGATING -> RESOLVED -> CLOSED`.
- `POST /api/incidents/:id/rca`: submit RCA and calculate MTTR.
- `GET /api/metrics`: current throughput counters and severity totals.
- `GET /health`: health, queue depth, active incident count, and metrics.

## Backpressure and Burst Handling

The ingestion API does minimal synchronous work. Valid signals are accepted into a bounded in-memory queue and processed by an async batch worker. This protects the HTTP path when persistence is slow.

Backpressure controls:

- Token-bucket rate limiter per client IP. Default: `RATE_LIMIT_PER_SEC=500`.
- Bounded queue. Default: `QUEUE_LIMIT=25000`.
- Batch persistence. Default: `BATCH_SIZE=500`.
- `503 backpressure` response when queue capacity would be exceeded.
- Retry wrapper for persistence writes with short exponential-style backoff.

This means a burst of signals does not directly block on disk writes. If the process is pushed beyond safe memory limits, it rejects new traffic instead of crashing.

## Debouncing Logic

Signals are grouped by `componentId` in a 10-second debounce window. The first signal creates a work item; later signals for the same component inside that window are linked to the same work item in the raw signal store. For example, 100 `CACHE_CLUSTER_01` signals in 10 seconds produce one incident with `signalCount=100`.

## Workflow and Design Patterns

- Alerting strategy: `alertFor(componentType)` maps component classes to severity, channel, and responder group. RDBMS failures become P0 pager incidents, cache failures become P2 Slack incidents, and unknowns become P3 triage items.
- State pattern: allowed transitions are encoded centrally so invalid moves are rejected. `CLOSED` is blocked unless a complete RCA exists.
- Mandatory RCA: `startTime`, `endTime`, `rootCauseCategory`, `fixApplied`, and `preventionSteps` are required before closure.
- MTTR: calculated automatically as seconds between RCA start and end time.

## Observability

- `/health` exposes status, queue depth, active incident count, and counters.
- Console metrics are printed every 5 seconds:

```text
[metrics] signals/sec=120.40 queue=0 accepted=1204 processed=1204 rejected=0 dropped=0
```

## Tests

```bash
node --test backend/tests/*.test.js
```

Covered:

- RCA required-field validation.
- Complete RCA validation.
- Alerting strategy for RDBMS P0 incidents.

## Security and Resilience Notes

- Rate limiting protects the ingestion API from cascading overload.
- JSON parsing and required-field validation reject malformed signals.
- File writes use atomic replacement for source-of-truth JSON files.
- Raw signal writes are append-only for auditability.
- CORS is enabled for local dashboard integration.
- The frontend proxies API requests through its service, avoiding hardcoded browser-side container hostnames.

## Repository Layout

```text
backend/
  src/server.js
  tests/rca.test.js
  scripts/replay-sample.js
frontend/
  public/
  server.js
sample-data/
docs/
prompts/
docker-compose.yml
```

## Submission Checklist

- [x] Running backend and frontend.
- [x] `/backend` and `/frontend` included.
- [x] Docker Compose packaging.
- [x] Architecture diagram.
- [x] Backpressure section.
- [x] Sample data.
- [x] Prompt/spec/plan markdowns checked in.
- [x] RCA validation tests.
- [ ] Push to GitHub.
- [ ] Add GitHub URL to final PDF.
- [ ] Submit one PDF named `Anand - Infrastructure - SRE Intern Assignment.pdf`.
