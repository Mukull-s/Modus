# Problem 4 — AI Voice Agent Safety & Invariant Verification

Candidate Name: [Full Name]
Institution & Roll Identifier: [College Name | Roll Number]
GitHub Repository Link: [Repository URL]
Target Commit Hash: [7-to-40 character SHA]

## 1. Problem Definition

Voice agents make promises, collect data, and speak to customers at scale. A
single missed guarantee or leaked card number is a compliance incident. The
system must audit each transcript against a versioned policy, attach verifiable
evidence, and never report `PASSED` when evaluation was incomplete. It must stay
correct under duplicates, provider outages, crashes, and prompt injection. The
target averages 1.16 calls/second (100,000/day), so burst handling matters most.

## 2. Solution Approach with Use Case

A client submits a transcript to `POST /api/v1/calls` with an idempotency key.
One PostgreSQL transaction stores the normalized call, pins the active policy
version, creates a `QUEUED` audit run, writes audit events, and inserts an
outbox row. The API returns immediately. An outbox dispatcher publishes the job
to BullMQ; the worker claims the run with a row lock, evaluates deterministic
rules, sends only redacted text to the semantic provider, validates every
returned quote against the stored transcript, aggregates one verdict, and
finalizes immutably. Reviewers append decisions to
`NEEDS_REVIEW`/`INCONCLUSIVE` audits without altering the automated result.
Replay creates a new run, preserving history.

Trade-off: PostgreSQL transactions and row locks cost latency but make
duplicate delivery harmless; a single provider call per audit is cheaper than
multi-model voting.

## 3. User Interface Design

Backend-only by scope. The interface is the documented JSON API: ingestion,
call/audit/findings reads, policy draft/publish, review decisions, replay, and
health. Errors are consistent (`code`, `message`, `details`, `requestId`).
No frontend is claimed.

## 4. System Architecture & Technical Approach

Node.js 22, strict TypeScript, Express 5, PostgreSQL 16 with Prisma migrations,
Redis/BullMQ, Zod, and Jest/Supertest/fast-check. Execution status and
compliance verdict are separate state machines. Policy checks are data, not
code: `forbidden_phrase`, `required_phrase`, `forbidden_pattern`,
`metadata_constraint`, and `transcript_structure`, plus semantic and combined
modes. Regexes pass `safe-regex2` before acceptance. Evidence stores UTF-16
offsets, excerpt, and SHA-256; PII masking preserves offsets so provider quotes
map back to raw text. Policy content is hashed, published versions are
immutable, and every run records evaluator, prompt, and config versions. A
transactional outbox decouples commit from Redis; `SKIP LOCKED` claims prevent
double dispatch, and a reconciler recovers stale rows and stuck runs.

## 5. Invariants, Concurrency & Edge Conditions

Enforced invariants: I1 `PASSED` needs 100% mandatory coverage; I2 provider or
execution failure cannot pass; I3/I4 idempotent replay and payload-conflict
detection; I5 no duplicate findings or non-replay runs; I6 evidence must be
valid or explicitly unavailable; I7 critical deterministic findings cannot be
suppressed; I8 immutable pinned policy; I9 completed runs immutable, replay
adds a run; I10 reviews never erase results; I11 transition plus audit event are
atomic; I12 Redis loss cannot lose an audit; I13 illegal transitions rejected;
I14 prompt injection cannot bypass deterministic checks. Database check
constraints, a partial unique index, and triggers enforce these even if
application code is bypassed. Tests cover concurrent ingestion/dispatch, outbox
recovery, timeouts, malformed output, invalid evidence, injection, replay, and
review.

## 6. Empirical Benchmarks & Performance Metrics

Environment: one Windows machine, Docker Compose, Node 22.15.0, mock provider.
`npm test`: 10 suites, 68 tests passed. Clean-database migration: 2 migrations,
13 tables, 12 triggers. One-command demo: 5/5 expected verdicts, valid evidence
hashes, replay 200. Benchmark (100 calls, concurrency 10): ingestion p50 89 ms,
p95 186 ms, p99 201 ms; end-to-end p50 4096 ms, p95 5235 ms, p99 5244 ms;
16.18 completed audits/s; 0 failures. These are local mock numbers, not
production capacity or accuracy claims.

## 7. Trade-Off Analysis & Scalability Limits

A modular monolith with two processes was chosen over microservices: fewer
failure modes, simpler transactions, reproducible local execution.
At-least-once delivery plus idempotent database effects trades duplicate work
for durability. Known limits: no authentication/RBAC; lexical mock semantics;
one provider call per audit; no retention/partitioning; in-worker reconciler
loops; no live vendor test. At 10× load the
likely bottlenecks are provider quota/latency and PostgreSQL write contention.
Remediation: separate reconciler/scheduler, bounded provider concurrency with
backpressure, table partitioning and archival, read replicas for listing, and
authenticated gateway/RBAC. No 100,000/day capacity is claimed from this run.

## 8. AI Assistance Audit Log

Tools used: OpenCode with DeepSeek V4.1 Flash Free, plus standard compiler/test
tooling. Two AI-generated flaws were caught and fixed. First, the
Docker runtime crashed because Prisma was generated for
`debian-openssl-1.1.x` while the image required `3.0.x`; diagnosis was the
startup engine error, fix was explicit `binaryTargets = ["native",
"debian-openssl-3.0.x"]` and a rebuild. Second, the mock provider flagged
"I cannot promise an outcome" as a violation; diagnosis was a naive substring
match ignoring negation, fix was a negation-aware check plus a compliant
regression case. Tests and manual evidence validation were used to verify both
fixes.
