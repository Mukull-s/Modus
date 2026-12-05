 <img width="2172" height="724" alt="Modus: AI Accountability in Space" src="https://github.com/user-attachments/assets/92b5a59a-2c5c-473a-9ac0-c96fc0b91fd9" />

# Modus

**AI Voice Agent Safety & Invariant Verification**

Modus is an audit platform for evaluating autonomous voice-agent conversations against versioned policies. It combines deterministic rule evaluation, semantic checks, evidence validation and immutable audit records to make compliance decisions traceable and reviewable.

It is designed around a simple principle: **an audit must never report compliance without sufficient verified evidence.**

## Overview

Voice agents can make unauthorized promises, disclose sensitive information or violate operational policies. Detecting these failures consistently requires more than keyword matching or an LLM-generated judgment.

Modus provides an asynchronous audit pipeline that:

- Ingests call transcripts with idempotent request handling.
- Evaluates versioned policies using deterministic and semantic checks.
- Validates evidence against the original transcript.
- Aggregates findings into a single compliance verdict.
- Preserves automated results and subsequent human review decisions.
- Recovers accepted audit work after queue or worker interruptions.

The core platform is built with Node.js and TypeScript. An optional web dashboard provides operational visibility into calls, audits, reviews, policies and system health.

## Architecture

Modus uses a modular monolith with independently running API and worker processes.

```mermaid
flowchart TD
    A[Client / Dashboard] --> B[Express API]
    B -->|Atomic transaction| C[(PostgreSQL)]
    C --> D[Transactional Outbox]
    D --> E[Redis / BullMQ]
    E --> F[Audit Worker]
    F --> G[Deterministic Rules]
    F --> H[Semantic Evaluator]
    G --> I[Evidence Validation]
    H --> I
    I --> J[Verdict Aggregation]
    J --> C
    C --> A
```

**PostgreSQL is the source of truth.** Redis and BullMQ handle job transport, not authoritative audit state.

The API commits the call, audit run and outbox event in one database transaction. The dispatcher publishes pending work to BullMQ, while workers claim audit runs using database locking and finalize results through guarded state transitions.

This design uses at-least-once delivery with idempotent processing rather than relying on distributed exactly-once execution.

## Core guarantees

| Guarantee | Implementation |
|---|---|
| Idempotent ingestion | Request identity and payload hash validation |
| Durable dispatch | Transactional outbox and recovery process |
| Policy consistency | Versioned, hashed and immutable published policies |
| Evidence integrity | Transcript-bound evidence spans and content hashes |
| Verdict consistency | Centralized verdict aggregation |
| Safe failure handling | Incomplete or unreliable evaluation cannot produce `PASSED` |
| Review traceability | Human decisions stored separately from automated verdicts |
| Audit history | Append-only events and database-enforced immutability |

### Compliance verdicts

Modus separates execution status from compliance outcome.

**Execution status:** `QUEUED`, `RUNNING`, `RETRY_WAIT`, `COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`

**Compliance verdict:** `PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`

A `PASSED` verdict requires complete mandatory-check coverage, passing results, valid evidence and no unresolved ambiguity or provider failure. Confirmed critical deterministic findings cannot be overridden by semantic evaluator output.

## Policy evaluation

Policies are versioned and immutable after publication. Each policy can combine deterministic and semantic checks.

Supported deterministic rule types:

- `forbidden_phrase`
- `required_phrase`
- `forbidden_pattern`
- `metadata_constraint`
- `transcript_structure`

Semantic evaluation supports an optional OpenAI-compatible HTTP provider. Transcript content is treated as untrusted input, and PII redaction is applied before external semantic evaluation when enabled.

The default mock provider supports reproducible demos and fault testing. It is not intended to represent real-world language-model accuracy.

## Technology

| Layer | Technology |
|---|---|
| Runtime | Node.js 22.15.0 |
| Language | TypeScript |
| API | Express 5 |
| Database | PostgreSQL 16 |
| ORM | Prisma 6 |
| Queue | Redis and BullMQ |
| Validation | Zod |
| Frontend | React, TypeScript, Vite |
| Web server | Nginx |
| Testing | Jest, Supertest, fast-check |
| Deployment | Docker and Docker Compose |

## Quick start

**Requirements:** Docker Engine or Docker Desktop with Docker Compose v2.

Start the complete demo:

```bash
docker compose up --build
```

This starts PostgreSQL, Redis, database migrations, seed data, the API and worker, then executes a five-case audit demonstration.

The demo verifies expected verdicts, evidence integrity and idempotent ingestion. It exits successfully only when the expected checks pass.

To include the optional dashboard:

```bash
docker compose --profile web up --build -d
docker compose wait demo
```

Open:

- Dashboard: http://localhost:5173
- API: http://localhost:3000
- Health: http://localhost:3000/api/v1/health

Stop the environment:

```bash
docker compose down
```

To remove the development database volume and start fresh:

```bash
docker compose down -v
docker compose up --build
```

**Note:** The last command permanently deletes the local Docker database volume.

The clean-volume demo, including the dashboard build, migrations, seed and five-case execution, was measured at **29.54 seconds** on the documented Windows Docker Desktop environment.

## Development

For local development, use Node.js 22.15.0, npm, PostgreSQL 16 and Redis 7.

```bash
npm ci
cp .env.example .env
npm run db:generate
npm run db:migrate
npm run db:seed
```

Run the API and worker in separate terminals:

```bash
npm run dev:api
npm run dev:worker
```

Run the dashboard separately:

```bash
cd frontend
npm ci
npm run dev
```

## API

All endpoints use the `/api/v1` base path.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/calls` | Ingest a call and schedule an audit |
| GET | `/calls` | List and filter calls |
| GET | `/calls/:id` | Retrieve call details |
| GET | `/audits` | Search and filter audits |
| GET | `/audits/metrics` | Retrieve dashboard metrics |
| GET | `/audits/:id` | Retrieve audit details |
| GET | `/audits/:id/findings` | Retrieve findings and evidence |
| POST | `/audits/:id/replay` | Schedule a new audit run |
| GET / POST | `/policies` | List policies and create drafts |
| POST | `/policies/:id/publish` | Publish an immutable policy version |
| GET | `/reviews` | Retrieve audits awaiting review |
| POST | `/reviews/:id/decisions` | Append a human review decision |
| GET | `/health` | Check dependency and worker health |

Call ingestion requires an `Idempotency-Key`. Repeating the same request returns the existing resource; reusing the key with a different payload returns a conflict.

## Verification

The automated suite covers domain logic, API contracts, concurrency, evidence validation, verdict aggregation, state transitions, outbox recovery and failure handling.

Latest recorded results:

| Verification | Result |
|---|---:|
| Jest suites | 10 passed |
| Automated tests | 72 passed |
| Clean-volume Docker demo | 29.54 seconds |
| Browser viewport checks | 4 tested |
| Frontend typecheck and build | Passed |

### Local benchmark

Measured using the mock provider on Windows with Node.js 22.15.0, PostgreSQL 16.4, Redis 7.2.5 and worker concurrency 4.

| Workload | Throughput | End-to-end p50 | End-to-end p95 | Failures |
|---|---:|---:|---:|---:|
| 100 calls, concurrency 10 | 15.56 audits/s | 4,303 ms | 5,511 ms | 0 |
| 250 calls, concurrency 25 | 16.17 audits/s | 8,238 ms | 11,718 ms | 0 |

These are local mock-provider measurements. They do not establish production capacity, live LLM performance or a guaranteed 100,000-calls-per-day service level.

Run the benchmark with:

```bash
npm run benchmark
```

Run tests and static checks:

```bash
npm test
npm run typecheck
npm run build
```

## Project structure

```text
src/
  api/          HTTP routes and middleware
  config/       Environment validation
  domain/       Rules, policies, verdicts and state machines
  lib/          Database, Redis and shared utilities
  providers/    Semantic evaluator implementations
  scripts/      Seed, demo and benchmark
  services/     Ingestion, audit, outbox and review logic
  server.ts     API entry point
  worker.ts     Background worker entry point

prisma/
  schema.prisma
  migrations/

tests/
  unit/
  integration/
  helpers/

frontend/       Optional operational dashboard
docker/         Database initialization
```

## Limitations

Modus is an engineering prototype, not a production-certified compliance service.

- Authentication, role-based access control and HTTP rate limiting are not implemented. Do not expose the API publicly without additional access controls.
- The default semantic evaluator is a mock. The HTTP provider adapter has not been validated against a live external provider.
- The HTTP semantic adapter has limited automated test coverage.
- The backend dependency audit reports five high-severity advisories in transitive dependencies.
- Long-term transcript retention, archival and database partitioning are not implemented.
- Performance measurements use a local mock provider and do not establish production-scale capacity.
- Telephony integration, speech-to-text, Kafka, Kubernetes and regulatory certification are outside the current scope.

---

**Modus — Making AI agent decisions traceable, testable and accountable.**