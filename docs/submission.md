# Anand - Infrastructure / SRE Intern Assignment

## GitHub Repository

`https://github.com/Devel955/zeotap-incident-management-system`

## Project Summary

This submission implements a Mission-Critical Incident Management System for high-volume distributed-stack signals. The system ingests signals asynchronously, applies rate limiting and backpressure, debounces repeated component failures into work items, stores raw signals and structured incidents separately, and provides a dashboard workflow through RCA-backed closure.

## How to Run

```bash
docker compose up --build
```

Open:

- Dashboard: <http://localhost:5173>
- Health endpoint: <http://localhost:8080/health>

## Key Features

- Async ingestion with bounded queue.
- Token-bucket ingestion rate limiting.
- 10-second component debouncing.
- Raw signal audit log, work item source of truth, RCA records, aggregation sink, and dashboard cache.
- Incident state workflow: `OPEN -> INVESTIGATING -> RESOLVED -> CLOSED`.
- Mandatory RCA validation before closure.
- MTTR calculation from incident start to RCA end time.
- `/health` endpoint and 5-second throughput console metrics.
- Responsive dashboard with live feed, incident details, raw signals, state transitions, and RCA form.
- Unit tests for RCA validation and alert strategy.

## Backpressure

The API accepts valid signals into a bounded in-memory queue and returns quickly. A background batch worker drains the queue and writes to storage with retry logic. If the queue is full, the API returns `503 backpressure`; if a client exceeds its token bucket, it returns `429 rate_limited`. This prevents slow persistence from taking down the ingestion path.

## Testing

```bash
node --test backend/tests/*.test.js
```

## Notes

The implementation uses local files to model production storage responsibilities in a reviewer-friendly way. In production, the same boundaries map naturally to an object/log store for raw signals, a relational database for work items/RCA transactions, a cache for dashboard state, and a timeseries store for aggregations.
