# Problem 4 — AI Voice Agent Safety & Invariant Verification

**Candidate Name:** Mukul Singhal  
**Institution & Roll Identifier:** VIT Bhopal University | 23BCE10297  
**GitHub Repository:** https://github.com/Mukull-s/Modus  
**Target Commit Hash:** ef40e060d4d00e2eed3c0880a2c63ec29250bf4c

## 1. Problem Definition

Autonomous voice agents can make unauthorized promises, disclose sensitive information, or violate operational policies. At 100,000 calls per day (approximately 1.16 calls/second on average), auditing must remain reliable under duplicate requests, traffic bursts, infrastructure failures, prompt injection, and unreliable semantic evaluators. A compliance verdict must never be marked `PASSED` without complete, validated evidence.

## 2. Solution Approach

1. A client submits a transcript and `Idempotency-Key` to `POST /api/v1/calls`.
2. A PostgreSQL transaction normalizes the transcript, computes payload hashes, pins the published policy version, creates an audit run and event records, and inserts an outbox event.
3. The outbox dispatcher claims pending events using `FOR UPDATE SKIP LOCKED` and publishes jobs to Redis through BullMQ.
4. A worker claims the audit run, executes deterministic and semantic checks, validates evidence against the stored transcript, and computes the final verdict.
5. Reviewers append decisions without modifying the automated verdict. Replay creates a separate audit run.

**Trade-off:** Persisting the outbox event in the ingestion transaction adds database work but prevents accepted audits from being lost when Redis is unavailable.

## 3. User Interface Design

The versioned REST API (`/api/v1`) is the primary interface. An optional React, TypeScript and Vite dashboard, served through Nginx, provides call and audit search, compliance metrics, evidence highlighting, review decisions, policy hashes, and dependency health. Dashboard metrics are aggregated from PostgreSQL rather than fabricated client-side values.

## 4. System Architecture & Technical Approach

The platform uses Node.js 22.15.0, TypeScript, Express 5, PostgreSQL 16, Prisma 6.19.3, Redis, BullMQ and Zod. Jest, Supertest and `fast-check` support automated verification.

Execution state (`QUEUED`, `RUNNING`, `RETRY_WAIT`, `COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`) is separate from compliance verdict (`PASSED`, `FLAGGED`, `NEEDS_REVIEW`, `INCONCLUSIVE`).

Policies support deterministic, semantic and combined checks. Deterministic rules include phrase matching, safe regular expressions, metadata constraints and transcript-structure validation. PII redaction is applied before external semantic evaluation. Published policy versions are SHA-256 hashed and immutable.

## 5. Invariants, Concurrency & Edge Conditions

Fourteen invariants (`I1`–`I14`) govern ingestion, evaluation, recovery and review. `PASSED` requires 100% mandatory-check coverage, no findings or ambiguity, valid evidence, and completed execution. Critical deterministic findings cannot be suppressed by semantic output or provider failures.

Idempotency conflicts return `409`. Database constraints, 12 triggers and a partial unique index protect terminal audit records, published policies, review history and non-replay audit uniqueness. Tests cover concurrent ingestion, duplicate delivery, Redis recovery, worker lease ownership, provider failures and review conflicts.

## 6. Empirical Benchmarks & Performance Metrics

Measured on Windows with Node.js 22.15.0, PostgreSQL 16.4, Redis 7.2.5, mock provider mode and worker concurrency 4.

- **Automated tests:** 10 suites, 72 tests passed in 27.06 seconds.
- **Database:** 2 migrations, 12 application tables plus Prisma's migration table, and 12 triggers.
- **Docker demo:** Clean-volume build, migrations, seed and five-case demo completed in 29.54 seconds.
- **100-call workload, concurrency 10:** Ingestion p50/p95/p99 of 87/163/186 ms; end-to-end p50/p95/p99 of 4,303/5,511/5,518 ms; throughput of 15.56 audits/second; zero failures.
- **250-call workload, concurrency 25:** End-to-end p50/p95/p99 of 8,238/11,718/12,649 ms; throughput of 16.17 audits/second; zero failures. All 250 audits completed after Redis outage recovery, with zero unfinished audits.

These are local mock-provider measurements, not live LLM performance or proof of a 100,000-calls-per-day production SLA.

## 7. Trade-Off Analysis & Scalability Limits

A two-process modular monolith keeps database transactions simpler than a distributed microservice design. Current limitations include missing API authentication, RBAC and rate limiting; a lexical mock evaluator; limited HTTP semantic-provider test coverage (6.45%); and recovery scheduling within the worker process.

At 10× workload, external LLM latency and PostgreSQL writes are expected bottlenecks. A production scaling path would introduce bounded provider concurrency, database partitioning, read replicas, dedicated scheduling and an authentication gateway.

The backend dependency audit also reports five high-severity transitive advisories. Major dependency upgrades were deferred to avoid unverified breaking changes before submission.

## 8. AI Assistance Audit Log

**Tools used:** OpenCode (DeepSeek V4.1 Flash Free) for initial backend construction; Google Antigravity (Gemini) for engineering audits, dashboard implementation and verification.

Three AI-assisted defects were identified and corrected:

1. **Prisma Docker compatibility:** An OpenSSL binary-target mismatch caused Prisma to fail in the container. The schema was updated with `native` and `debian-openssl-3.0.x` binary targets and verified in Docker.
2. **Negation handling:** The mock evaluator incorrectly flagged the phrase "I cannot promise an outcome." Negation checks were added and verified with unit and demo tests.
3. **Mobile layout overflow:** Unbroken 64-character hashes overflowed the Policies page at 390×844. CSS `min-width: 0` and `word-break: break-all` corrected the issue, verified across four viewport sizes.