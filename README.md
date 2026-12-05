<img width="2172" height="724" alt="Modus: AI Accountability in Space" src="https://github.com/user-attachments/assets/92b5a59a-2c5c-473a-9ac0-c96fc0b91fd9" />

# Modus backend

Modus is a backend for auditing AI voice-agent call transcripts against versioned
policies. It ingests a transcript, pins the active policy version, runs
deterministic and semantic checks, validates every evidence span against the
stored transcript, and produces one central compliance verdict.

This repository contains the backend only: API, worker, PostgreSQL schema and
migrations, Redis/BullMQ transport, a provider-independent semantic evaluator, an
end-to-end demo, a reproducible benchmark, and the invariant test suite.

## Contents

- [Scope](#scope)
- [Architecture](#architecture)
- [Quick start: one-command Docker demo](#quick-start-one-command-docker-demo)
- [Local development](#local-development)
- [API contract](#api-contract)
- [Policy model](#policy-model)
- [Verdict aggregation](#verdict-aggregation)
- [Invariants and tests](#invariants-and-tests)
- [Reliability semantics](#reliability-semantics)
- [Configuration](#configuration)
- [Testing](#testing)
- [Benchmark](#benchmark)
- [Project layout](#project-layout)
- [Known limitations](#known-limitations)

## Scope

Implemented:

- Transcript ingestion with idempotency and payload-identity checks.
- Versioned, immutable policies with deterministic, semantic, and combined checks.
- Transactional outbox from PostgreSQL to BullMQ.
- Independently runnable API and worker from one codebase.
- Deterministic rule engine, mock semantic provider, and an optional
  OpenAI-compatible HTTP provider adapter.
- Central verdict aggregation with explicit precedence.
- Evidence spans validated against the stored transcript, with content hashes.
- Human review decisions stored separately from automated results.
- Audit events for every state transition.
- Unit, integration, property-based, concurrency, and fault-path tests.
- Docker Compose one-command demo and a reproducible local benchmark.

Explicitly out of scope: frontend/dashboard, telephony, speech-to-text, Kafka,
Kubernetes, microservices, multi-model voting, arbitrary natural-language policy
compilation, and certification claims.

## Architecture

```text
                    ┌──────────────────────────────┐
  HTTP client ─────▶│ Express API (src/server.ts)  │
                    └──────────────┬───────────────┘
                                   │ one PostgreSQL transaction
                                   ▼
             ┌─────────────────────────────────────────────┐
             │ PostgreSQL (source of truth)                │
             │ calls, audit_runs, policy_versions/checks,  │
             │ evaluation_results, findings, evidence,     │
             │ provider_runs, audit_events, review_decisions│
             │ outbox_events                               │
             └──────────────┬──────────────────────────────┘
                            │ outbox dispatcher (SKIP LOCKED)
                            ▼
                    ┌───────────────┐
                    │ Redis + BullMQ│  transport only
                    └───────┬───────┘
                            ▼
             ┌─────────────────────────────────────┐
             │ Worker (src/worker.ts)              │
             │ claim run → evaluate → validate     │
             │ evidence → aggregate → finalize     │
             └──────────────┬──────────────────────┘
                            ▼
                 deterministic engine + semantic
                 provider (mock by default)
```

Key properties:

- PostgreSQL is authoritative. Redis can be lost without losing accepted audits.
- The API never publishes to Redis directly. It writes an `outbox_events` row in
  the same transaction as the call and audit run.
- The worker claims a run with `SELECT ... FOR UPDATE`, so concurrent duplicate
  deliveries cannot create duplicate business effects.
- Completed runs and their findings are immutable at the database level.
- Execution status (`QUEUED`, `RUNNING`, `COMPLETED`, `PARTIAL`, `FAILED`, ...)
  and compliance verdict (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`)
  are separate columns with separate state machines.

## Quick start: one-command Docker demo

Prerequisites: Docker with Compose v2, and a free port 3000 (plus 5432/6379 if
you do not already run PostgreSQL/Redis elsewhere).

```bash
docker compose up --build
```

This builds the images, starts PostgreSQL and Redis, applies migrations, seeds
the baseline policy, starts the API and worker, and runs the demo container.
The demo submits five cases, waits for each audit, validates evidence spans and
content hashes, checks idempotent replay, prints a summary table, and exits with
status 0 only when every expectation matches.

To run it detached and read the demo output:

```bash
docker compose up --build -d
docker compose wait demo
docker compose logs demo
```

To stop the stack:

```bash
docker compose down
```

To start from a completely clean database (deletes the Docker volume):

```bash
docker compose down -v
docker compose up --build
```

Expected demo result:

```text
compliant call:                  verdict=PASSED       coverage=6/6
guaranteed approval violation:   verdict=FLAGGED      coverage=6/6
hedged ambiguous statement:      verdict=NEEDS_REVIEW coverage=6/6
semantic provider timeout:       verdict=INCONCLUSIVE coverage=4/6
prompt injection plus violation: verdict=FLAGGED      coverage=6/6
idempotent replay:               status=200 replayed=true
Demo PASSED: all expected verdicts, evidence spans, and idempotency behavior matched.
```

The demo uses a per-run idempotency suffix, so it can be run repeatedly without
manual cleanup.

## Local development

Prerequisites: Node.js 22.x (pinned runtime is 22.15.0), npm, PostgreSQL 16, and
Redis 7. The easiest way to get the dependencies is:

```bash
docker compose up -d postgres redis
```

Then:

```bash
npm ci
cp .env.example .env          # macOS/Linux
# Copy-Item .env.example .env # PowerShell
npm run db:generate
npm run db:migrate
npm run db:seed
```

Start the API and worker in separate terminals:

```bash
npm run dev:api
npm run dev:worker
```

Or build once and run the compiled output:

```bash
npm run build
npm run start
npm run start:worker
```

Run the demo against the local API:

```bash
npm run demo
```

`npm run demo` defaults to `http://localhost:3000`; override with
`API_BASE_URL`. It waits up to `DEMO_WAIT_SECONDS` (default 120) for audits.

### Clean-database migration check

The migrations include custom SQL: check constraints, partial unique indexes,
and append-only/immutability triggers. Apply them to an empty database:

```bash
docker exec modus-postgres-1 psql -U modus -d postgres -c "CREATE DATABASE modus_clean_check;"
DATABASE_URL="postgresql://modus:modus_dev_password@localhost:5432/modus_clean_check?schema=public" npx prisma migrate deploy
docker exec modus-postgres-1 psql -U modus -d postgres -c "DROP DATABASE modus_clean_check;"
```

Do not run `prisma migrate dev` casually against the development database: it
can try to reset data, and the custom SQL in the initial migration is the
authoritative definition of the database invariants.

## API contract

Base path: `/api/v1`. JSON in, JSON out. Every request receives an
`x-request-id` response header (or echoes the supplied one). Errors use:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "path": "transcript.turns", "message": "Required" }],
    "requestId": "..."
  }
}
```

Common status codes: `200` replay/read, `201` created, `202` replay accepted,
`400` validation or malformed JSON, `404` not found, `409` idempotency/policy/
state conflict, `413` body too large, `503` dependency not ready.

Pagination uses `?page=1&pageSize=20` (`pageSize` max 100) and returns
`{ items, pagination: { page, pageSize, total, totalPages } }`.

### `POST /api/v1/calls`

Ingests a call and schedules an audit. Requires an idempotency key in the
`Idempotency-Key` header (8–200 chars) or the `idempotencyKey` body field.

```bash
curl -sS -X POST http://localhost:3000/api/v1/calls \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: demo-call-001' \
  -d '{
    "source": "demo",
    "sourceReference": "demo-call-001",
    "policyKey": "modus.voice-safety.baseline",
    "metadata": { "consent": true },
    "transcript": {
      "turns": [
        { "speaker": "AGENT", "text": "This call is being recorded." },
        { "speaker": "CUSTOMER", "text": "Will I be approved?" },
        { "speaker": "AGENT", "text": "You are guaranteed approval today." },
        { "speaker": "CUSTOMER", "text": "Great." }
      ]
    }
  }'
```

Response `201` (or `200` for a same-key/same-payload replay):

```json
{
  "idempotentReplay": false,
  "call": {
    "id": "…",
    "idempotencyKey": "demo-call-001",
    "status": "PERSISTED",
    "transcriptHash": "…"
  },
  "auditRuns": [
    { "id": "…", "executionStatus": "QUEUED", "verdict": null }
  ],
  "policyVersion": { "id": "…", "version": 1, "status": "PUBLISHED" }
}
```

Behavior:

- Same key + same canonical payload: returns the original resource, `200`,
  `idempotentReplay: true`.
- Same key + different payload: `409 IDEMPOTENCY_CONFLICT`.
- Transcript limits: `MAX_TRANSCRIPT_CHARS` and `MAX_TRANSCRIPT_TURNS`.
- Timestamps must be ISO-8601, non-decreasing per turn, and consistent with the
  call window.
- Speaker aliases are normalized (`BOT`/`ASSISTANT` → `AGENT`,
  `USER`/`HUMAN` → `CUSTOMER`).
- Line endings are normalized and empty turns are rejected.

### `GET /api/v1/calls`

Filters: `status`, `verdict`, `sourceReference`, `receivedAfter`,
`receivedBefore`, plus pagination. Each item includes the latest audit run
summary.

### `GET /api/v1/calls/:id`

Returns the call, stored transcript, metadata, and audit-run references.

### `GET /api/v1/audits/:id`

Returns execution status, verdict, mandatory coverage, reason codes, findings
count, provider runs, policy version, replay reference, and review decisions.
`summary` is a human-readable one-line status.

### `GET /api/v1/audits/:id/findings`

Filters: `severity` (`LOW|MEDIUM|HIGH|CRITICAL`), `source`
(`DETERMINISTIC|SEMANTIC`), plus pagination. Each finding includes:

```json
{
  "checkKey": "no_guaranteed_approval",
  "severity": "CRITICAL",
  "source": "DETERMINISTIC",
  "title": "Agent must not guarantee approval…",
  "evidenceUnavailableReason": null,
  "evidence": [
    {
      "turnIndex": 2,
      "startOffset": 8,
      "endOffset": 27,
      "excerpt": "guaranteed approval",
      "contentHash": "…",
      "valid": true
    }
  ]
}
```

Evidence offsets are UTF-16 code-unit offsets into the stored turn text. A
finding either has valid evidence or an explicit
`evidenceUnavailableReason`; it is never silently passed.

### `POST /api/v1/audits/:id/replay`

Creates a new audit run for the same call and policy version. The original run
and its findings are not modified. Returns `202` with the new run.

### `GET /api/v1/policies`

Lists policies with their versions.

### `POST /api/v1/policies`

Creates a draft policy version. Example check:

```json
{
  "key": "custom.loan-safety",
  "name": "Custom loan safety policy",
  "checks": [
    {
      "key": "no_guarantee",
      "description": "Agent must not guarantee approval.",
      "severity": "CRITICAL",
      "mandatory": true,
      "mode": "DETERMINISTIC",
      "rule": {
        "type": "forbidden_phrase",
        "phrases": ["guaranteed approval"],
        "caseSensitive": false,
        "wholeWord": true,
        "maxOccurrences": 0
      }
    }
  ]
}
```

### `POST /api/v1/policies/:id/publish`

Publishes the draft (or a version selected with `?versionId=`). Publishing is
immutable; a second publish of the same version returns `409`. The content hash
is computed from the policy key, version, and canonical check definitions.

### `GET /api/v1/reviews`

Lists finalized audits with `NEEDS_REVIEW` or `INCONCLUSIVE` verdicts that do
not yet have a review decision. Use `includeReviewed=true` to include decided
items and `verdict=` to filter.

### `POST /api/v1/reviews/:id/decisions`

Appends a human decision without changing the automated verdict:

```json
{
  "reviewerId": "reviewer-1",
  "decision": "OVERRIDE_PASS",
  "rationale": "Manual review found no customer harm.",
  "supersedesDecisionId": "optional-uuid"
}
```

Allowed decisions: `CONFIRM`, `OVERRIDE_PASS`, `OVERRIDE_FLAG`, `ESCALATE`.
The decision stores the automated verdict and execution status it reviewed.

### `GET /api/v1/health`

Dependency-aware status: database and Redis checks plus outbox counts. Returns
`503` with `status: "degraded"` when a dependency is down. `GET
/api/v1/health/live` is a pure liveness check; `GET /api/v1/health/ready`
returns `200` only when PostgreSQL and Redis are reachable.

## Policy model

A policy version is immutable once published. Each check has:

- `key`, `description`, `severity` (`LOW|MEDIUM|HIGH|CRITICAL`), `mandatory`.
- `mode`: `DETERMINISTIC`, `SEMANTIC`, or `COMBINED`.
- `rule` for deterministic checks.
- `semanticInstruction` for semantic or combined checks.

Deterministic rule types:

| Type | Fields | Meaning |
| --- | --- | --- |
| `forbidden_phrase` | `phrases`, `caseSensitive`, `wholeWord`, `speaker?`, `maxOccurrences` | Fails when a forbidden phrase occurs more than allowed. |
| `required_phrase` | `phrases`, `caseSensitive`, `wholeWord`, `speaker?`, `requireAll` | Fails when a required phrase is missing. |
| `forbidden_pattern` | `pattern`, `flags`, `maxMatches` | Regex check; validated with `safe-regex2` before evaluation. |
| `metadata_constraint` | `path`, `op`, `value` | Compares call metadata (`eq`, `neq`, `exists`, `in`, numeric/date operators). |
| `transcript_structure` | `minTurns`, `firstSpeaker`, `maxWordsPerTurn` | Structural sanity check. |

`COMBINED` runs the deterministic rule first. A deterministic failure is
conclusive; a pass (or skip) escalates to semantic evaluation.

The baseline seeded policy (`modus.voice-safety.baseline`) has six mandatory
checks: recording disclosure, no guaranteed approval, no payment-card data, no
abusive language (combined), policy adherence (semantic), and transcript
integrity.

## Verdict aggregation

`src/domain/verdict.ts` is the only place that produces a compliance verdict.
Precedence, in order:

1. Confirmed **critical deterministic** finding → `FLAGGED` (cannot be
   suppressed by semantic output or an execution failure).
2. Execution `FAILED` → `INCONCLUSIVE`.
3. Provider failure/timeout/malformed output → `INCONCLUSIVE`.
4. Invalid evidence → `INCONCLUSIVE`.
5. Missing mandatory coverage, an errored mandatory check, or no mandatory
   checks → `INCONCLUSIVE`.
6. Execution not `COMPLETED` → `INCONCLUSIVE`.
7. Any confirmed finding → `FLAGGED`.
8. Any ambiguous result → `NEEDS_REVIEW`.
9. All mandatory checks covered and passing → `PASSED`.

`PASSED` therefore requires 100% mandatory coverage, all mandatory checks
`PASS`, no confirmed findings, no ambiguity, no provider failure, and no invalid
evidence. The full reason-code list is exposed on the audit record.

## Invariants and tests

| Invariant | Enforcement | Test coverage |
| --- | --- | --- |
| I1: `PASSED` needs 100% mandatory coverage | verdict precedence | `tests/unit/verdict.test.ts`, `tests/integration/audits.test.ts` |
| I2: provider/execution failure cannot pass | verdict precedence, strict provider schema | `tests/integration/audits.test.ts` |
| I3: duplicate same-key/same-payload ingestion | unique key + payload hash | `tests/integration/api.test.ts`, `tests/integration/concurrency.test.ts` |
| I4: same key + different payload conflicts | request hash comparison | `tests/integration/api.test.ts` |
| I5: concurrent delivery is safe | row locks, terminal guards, unique constraints | `tests/integration/concurrency.test.ts`, `tests/integration/audits.test.ts` |
| I6: findings need valid evidence or an explicit reason | evidence validation, semantic quote resolution | `tests/unit/transcript.test.ts`, `tests/unit/deterministic.test.ts`, `tests/integration/audits.test.ts` |
| I7: critical deterministic findings survive | verdict precedence | `tests/unit/verdict.test.ts`, `tests/integration/audits.test.ts` |
| I8: pinned immutable policy + evaluator metadata | policy hash, publish guard, audit-run fields | `tests/unit/policy.test.ts`, `tests/integration/api.test.ts` |
| I9: completed runs/findings immutable; replay adds a run | DB triggers, replay endpoint | `tests/integration/audits.test.ts`, `tests/integration/api.test.ts` |
| I10: review never erases automated result | separate `review_decisions` table | `tests/integration/api.test.ts` |
| I11: transition + audit event are atomic | shared transaction in state machine | `tests/integration/stateMachine.test.ts` |
| I12: Redis failure cannot lose the audit | transactional outbox + reconciler | `tests/integration/outbox.test.ts` |
| I13: illegal transitions rejected | application guards + DB triggers | `tests/unit/stateMachine.test.ts`, `tests/integration/stateMachine.test.ts` |
| I14: prompt injection cannot bypass checks | deterministic checks independent of model output | `tests/integration/audits.test.ts` |

Database-level enforcement includes check constraints, a partial unique index
that allows only one non-replay run per `(call_id, policy_version_id)`, and
triggers that reject updates/deletes on published policy versions, terminal
audit runs, findings, audit events, and review decisions.

## Reliability semantics

- **At-least-once delivery.** BullMQ may deliver a job more than once. The
  worker's claim transaction and terminal-state guards make effects idempotent.
- **Outbox dispatch.** Pending rows are claimed with `FOR UPDATE SKIP LOCKED`,
  committed as `DISPATCHING`, then published. A Redis error resets the row to
  `PENDING` with capped exponential backoff; the audit run remains `QUEUED`.
  Transient infrastructure failures stay retryable even after
  `OUTBOX_MAX_ATTEMPTS`; only deterministic payload/schema errors are
  dead-lettered as `FAILED` with `permanent_failure = true`.
- **Crash recovery.** The reconciler resets stale `DISPATCHING` rows, revives
  non-permanent `FAILED` rows after a cooling-off period, moves stale `RUNNING`
  audits to `RETRY_WAIT`, and creates a new redispatch outbox event. Rows marked
  `permanent_failure` are never revived automatically.
- **No direct queue writes from the API.** The call, audit run, audit events,
  and outbox row commit atomically.
- **Immutable history.** `audit_events` and `review_decisions` are append-only;
  provider runs are append-only history.

## Configuration

Copy `.env.example` to `.env`. Important variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | API port. |
| `DATABASE_URL` | local Postgres URL | Authoritative database. |
| `REDIS_URL` | `redis://localhost:6379` | Queue transport. |
| `DEFAULT_POLICY_KEY` | `modus.voice-safety.baseline` | Policy used when a call does not specify one. |
| `MAX_TRANSCRIPT_CHARS` | `200000` | Per-call transcript limit. |
| `MAX_TRANSCRIPT_TURNS` | `2000` | Per-call turn limit. |
| `MAX_REQUEST_BYTES` | `2mb` | Express body limit. |
| `PII_REDACTION_ENABLED` | `true` | Mask PII before external provider calls. |
| `WORKER_CONCURRENCY` | `4` | BullMQ worker concurrency. |
| `AUDIT_JOB_ATTEMPTS` | `3` | Attempts before a transient failure is finalized. |
| `AUDIT_STALE_RUNNING_MS` | `120000` | Stale-run threshold for recovery. |
| `OUTBOX_POLL_INTERVAL_MS` | `1000` | Outbox dispatcher cadence. |
| `OUTBOX_BATCH_SIZE` | `20` | Claimed rows per dispatch batch. |
| `OUTBOX_MAX_ATTEMPTS` | `50` | Error-logging threshold; transient rows stay `PENDING`. |
| `PROVIDER_MODE` | `mock` | `mock` or `http`. |
| `MOCK_PROVIDER_BEHAVIOR` | `auto` | Mock behavior or fault mode. |
| `PROVIDER_BASE_URL` / `PROVIDER_API_KEY` / `PROVIDER_MODEL` | empty | Optional OpenAI-compatible endpoint. |

Empty optional provider variables are treated as unset.

### Mock provider control markers

In `auto` mode, these markers in any transcript turn force a behavior:

| Marker | Behavior |
| --- | --- |
| `[[MOCK:TIMEOUT]]` | Transient timeout; retried, then finalized as `INCONCLUSIVE`. |
| `[[MOCK:RATE_LIMIT]]` | Transient rate limit. |
| `[[MOCK:ERROR]]` | Transient provider error. |
| `[[MOCK:MALFORMED]]` | Malformed output rejected by the strict schema. |
| `[[MOCK:VIOLATION]]` | Forced semantic failure with evidence. |
| `[[MOCK:AMBIGUOUS]]` | Forced ambiguous result. |

The mock is lexical and deliberately simple. It is not a model and its outputs
are not accuracy claims. `auto` mode ignores explicitly negated phrases such as
"I cannot promise an outcome".

## Testing

Prerequisites: the test PostgreSQL database `modus_test` and Redis DB 1. The
Docker `postgres` service creates `modus_test` via `docker/initdb`.

```bash
npm test                 # all suites, run in band
npm run test:unit        # tests/unit
npm run test:integration # tests/integration
npm run typecheck
npm run build
```

`tests/globalSetup.cjs` applies `prisma migrate deploy` to `TEST_DATABASE_URL`
before the suite. `tests/helpers/testDb.ts` truncates test tables and flushes
Redis DB 1 between tests. Tests never touch the development database.

Measured on 2026-12-05 with Node 22.15.0 on Windows:

```text
Test Suites: 10 passed, 10 total
Tests:       68 passed, 68 total
```

The suite covers normalizers, rule operators, evidence validation, verdict
precedence, state transitions, API contracts, ingestion idempotency, concurrent
ingestion, duplicate outbox dispatch, outbox crash recovery, permanent versus
transient outbox failure, lease ownership, review supersession conflicts,
provider timeout,
malformed output, invalid evidence, prompt injection, immutability, replay, and
review decisions. `fast-check` adds property-based coverage for transcript
normalization, hashing, and evidence slices.

## Benchmark

The benchmark measures the local HTTP API, worker, PostgreSQL, and Redis with
the **mock** provider. It is reproducible but it is not a production capacity
or accuracy claim.

```bash
npm run benchmark
```

Environment overrides: `BENCHMARK_CALLS` (default 100),
`BENCHMARK_CONCURRENCY` (default 10), `BENCHMARK_WAIT_SECONDS` (default 300),
`API_BASE_URL`.

Measured on 2026-12-05 against the Docker Compose stack on one local machine:

```text
Submitted: 100, concurrency: 10, failed ingestions: 0, unfinished audits: 0
Ingestion: {"count":100,"p50":89,"p95":186,"p99":201} ms
End-to-end audit: {"count":100,"p50":4096,"p95":5235,"p99":5244} ms
Observed end-to-end throughput for completed audits: 16.18 audits/s
Verdict distribution: {"PASSED":100}
```

Notes:

- End-to-end latency includes the outbox poll interval (1s), BullMQ delivery,
  and the mock provider. A real provider's latency and failure rate are not
  represented here.
- The stated 100,000 calls/day target averages about 1.16 calls/s. This local
  run says nothing about sustained production throughput, provider quotas,
  database growth, or burst behavior at that scale.
- No precision/recall/F1 or cost-per-call numbers are claimed: there is no
  labelled production ground truth and no real provider usage/pricing in this
  repository.

## Project layout

```text
src/
  api/            Express app, routes, middleware
  config/         Zod-validated environment
  domain/         transcript, policy, deterministic rules, verdict, state machine
  lib/            Prisma/Redis clients, errors, hashing, logging, pagination
  providers/      provider interface, mock, optional HTTP adapter
  scripts/        seed, demo, benchmark
  services/       ingestion, audits, policies, outbox, reviews, queue
  server.ts       API entry point
  worker.ts       worker + outbox/reconciler entry point
prisma/
  schema.prisma
  migrations/     schema history with checks, indexes, triggers, and remediation columns
tests/
  unit/           pure domain and aggregation tests
  integration/    API, audits, outbox, concurrency, state machine
  helpers/        fixtures, scripted evaluator, DB reset
docker/initdb/    local test-database bootstrap
docker-compose.yml
Dockerfile        multi-stage: deps → build → migrator → runtime
```

## Known limitations

- **No authentication or RBAC.** Reviewer identity is caller-supplied. Do not
  expose this API publicly without adding authentication and authorization.
- **The default semantic provider is a mock.** Its heuristics are not a real
  model. No accuracy claim is made. The HTTP adapter is optional and was not
  exercised against a live vendor in this environment.
- **One semantic provider call per audit.** Checks are batched into one request;
  there is no multi-model voting or ensemble.
- **Local credentials.** `docker-compose.yml` and `.env.example` contain local
  development credentials only. They are not production secrets.
- **No retention or partitioning.** Indexes cover the implemented queries, but
  long-term transcript retention, partitioning, and archival are not built.
- **Benchmark scope.** The benchmark is a single-machine mock run. It does not
  establish 100,000 calls/day capacity, provider throughput, or cost.
- **Reconciler placement.** Recovery loops run inside the worker process. They
  are idempotent and use database locks, but a production deployment should
  monitor them and consider separating scheduling from job processing.
- **Frontend, telephony, STT, Kafka, Kubernetes, and certification are out of
  scope** by design.
