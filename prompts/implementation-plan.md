# Implementation Plan

## Assignment Inputs

- Build a resilient Incident Management System for distributed-stack signals.
- Use async processing, rate limiting, debouncing, separated storage concerns, workflow state transitions, mandatory RCA, MTTR calculation, observability, tests, and a responsive UI.
- Package as a single GitHub repository with `/backend`, `/frontend`, Docker Compose, README, sample data, and checked-in prompts/plans.

## Design Decisions

1. Use dependency-light Node.js so the app is easy to run locally and inside Docker.
2. Model production storage separation using local files:
   - JSONL raw signal audit log.
   - JSON source of truth for work items.
   - JSON RCA records.
   - JSONL aggregation sink.
   - In-memory dashboard cache.
3. Keep ingestion hot path fast: parse, validate, rate-limit, enqueue, return `202`.
4. Process queued signals asynchronously in batches.
5. Use a 10-second component debounce window to link repeated signals to one work item.
6. Reject `CLOSED` transitions until the RCA object is complete.
7. Build a focused dashboard with live feed, detail panel, raw signal view, state controls, and RCA form.

## GPT Prompt Summary

The repository was created with GPT assistance using the assignment PDF and email instructions. The main prompts were:

- Read the assignment and identify mandatory deliverables.
- Build a compact running IMS with backend, frontend, Docker Compose, tests, README, and sample data.
- Ensure README and packaging are correct for a reviewer.
- Prepare a submission PDF source that includes the GitHub link requirement.
