-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('RECEIVED', 'VALIDATED', 'PERSISTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AuditExecutionStatus" AS ENUM ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ComplianceVerdict" AS ENUM ('PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE');

-- CreateEnum
CREATE TYPE "PolicyVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "EvaluationMode" AS ENUM ('DETERMINISTIC', 'SEMANTIC', 'COMBINED');

-- CreateEnum
CREATE TYPE "EvaluationStatus" AS ENUM ('PASS', 'FAIL', 'AMBIGUOUS', 'ERROR', 'SKIPPED');

-- CreateEnum
CREATE TYPE "FindingSource" AS ENUM ('DETERMINISTIC', 'SEMANTIC');

-- CreateEnum
CREATE TYPE "FindingStatus" AS ENUM ('CONFIRMED');

-- CreateEnum
CREATE TYPE "ProviderStatus" AS ENUM ('SUCCESS', 'TIMEOUT', 'RATE_LIMIT', 'PROVIDER_ERROR', 'MALFORMED_OUTPUT', 'INVALID_EVIDENCE');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'DISPATCHING', 'DISPATCHED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReviewDecisionType" AS ENUM ('CONFIRM', 'OVERRIDE_PASS', 'OVERRIDE_FLAG', 'ESCALATE');

-- CreateTable
CREATE TABLE "calls" (
    "id" UUID NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "source_reference" VARCHAR(500),
    "source" VARCHAR(100),
    "status" "CallStatus" NOT NULL DEFAULT 'RECEIVED',
    "transcript" JSONB NOT NULL,
    "canonical_transcript" TEXT NOT NULL,
    "transcript_hash" CHAR(64) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "call_started_at" TIMESTAMPTZ(3),
    "call_ended_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "policies" (
    "id" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "policy_versions" (
    "id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PolicyVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "content_hash" CHAR(64) NOT NULL,
    "effective_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "policy_checks" (
    "id" UUID NOT NULL,
    "policy_version_id" UUID NOT NULL,
    "check_key" VARCHAR(64) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "severity" "Severity" NOT NULL,
    "mandatory" BOOLEAN NOT NULL DEFAULT true,
    "mode" "EvaluationMode" NOT NULL,
    "rule" JSONB,
    "semantic_instruction" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "policy_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_runs" (
    "id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "policy_version_id" UUID NOT NULL,
    "execution_status" "AuditExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "verdict" "ComplianceVerdict",
    "coverage_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "mandatory_checks_total" INTEGER NOT NULL,
    "mandatory_checks_covered" INTEGER NOT NULL DEFAULT 0,
    "replay_of_run_id" UUID,
    "deduplication_key" VARCHAR(200),
    "evaluator_name" VARCHAR(100) NOT NULL,
    "evaluator_version" VARCHAR(50) NOT NULL,
    "prompt_version" VARCHAR(100) NOT NULL,
    "config_hash" CHAR(64) NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "failure_code" VARCHAR(100),
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audit_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_results" (
    "id" UUID NOT NULL,
    "audit_run_id" UUID NOT NULL,
    "check_key" VARCHAR(64) NOT NULL,
    "mode" "EvaluationMode" NOT NULL,
    "severity" "Severity" NOT NULL,
    "mandatory" BOOLEAN NOT NULL,
    "status" "EvaluationStatus" NOT NULL,
    "covered" BOOLEAN NOT NULL,
    "reasoning" TEXT,
    "confidence" DOUBLE PRECISION,
    "raw_output" JSONB,
    "provider_run_id" UUID,
    "evidence_valid" BOOLEAN,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evaluation_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_runs" (
    "id" UUID NOT NULL,
    "audit_run_id" UUID NOT NULL,
    "provider" VARCHAR(100) NOT NULL,
    "model" VARCHAR(120) NOT NULL,
    "prompt_version" VARCHAR(100) NOT NULL,
    "config_hash" CHAR(64) NOT NULL,
    "status" "ProviderStatus" NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "error_class" VARCHAR(100),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "findings" (
    "id" UUID NOT NULL,
    "audit_run_id" UUID NOT NULL,
    "check_key" VARCHAR(64) NOT NULL,
    "source" "FindingSource" NOT NULL,
    "severity" "Severity" NOT NULL,
    "status" "FindingStatus" NOT NULL DEFAULT 'CONFIRMED',
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL,
    "evidence_unavailable_reason" TEXT,
    "deduplication_key" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" UUID NOT NULL,
    "finding_id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "turn_index" INTEGER NOT NULL,
    "start_offset" INTEGER NOT NULL,
    "end_offset" INTEGER NOT NULL,
    "excerpt" TEXT NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "valid" BOOLEAN NOT NULL DEFAULT true,
    "validation_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_decisions" (
    "id" UUID NOT NULL,
    "audit_run_id" UUID NOT NULL,
    "reviewer_id" VARCHAR(200) NOT NULL,
    "decision" "ReviewDecisionType" NOT NULL,
    "rationale" TEXT NOT NULL,
    "automated_execution_status" "AuditExecutionStatus" NOT NULL,
    "automated_verdict" "ComplianceVerdict",
    "supersedes_decision_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "call_id" UUID,
    "audit_run_id" UUID,
    "aggregate_type" VARCHAR(50) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "from_state" VARCHAR(50),
    "to_state" VARCHAR(50),
    "actor" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(50) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "job_id" VARCHAR(200) NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(3),
    "dispatched_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "deduplication_key" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calls_idempotency_key_key" ON "calls"("idempotency_key");

-- CreateIndex
CREATE INDEX "calls_status_received_at_idx" ON "calls"("status", "received_at");

-- CreateIndex
CREATE INDEX "calls_transcript_hash_idx" ON "calls"("transcript_hash");

-- CreateIndex
CREATE UNIQUE INDEX "policies_key_key" ON "policies"("key");

-- CreateIndex
CREATE INDEX "policy_versions_status_effective_at_idx" ON "policy_versions"("status", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "policy_versions_policy_id_version_key" ON "policy_versions"("policy_id", "version");

-- CreateIndex
CREATE INDEX "policy_checks_policy_version_id_sort_order_idx" ON "policy_checks"("policy_version_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "policy_checks_policy_version_id_check_key_key" ON "policy_checks"("policy_version_id", "check_key");

-- CreateIndex
CREATE UNIQUE INDEX "audit_runs_deduplication_key_key" ON "audit_runs"("deduplication_key");

-- CreateIndex
CREATE INDEX "audit_runs_execution_status_updated_at_idx" ON "audit_runs"("execution_status", "updated_at");

-- CreateIndex
CREATE INDEX "audit_runs_call_id_created_at_idx" ON "audit_runs"("call_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_runs_verdict_idx" ON "audit_runs"("verdict");

-- CreateIndex
CREATE INDEX "audit_runs_policy_version_id_idx" ON "audit_runs"("policy_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_results_audit_run_id_check_key_key" ON "evaluation_results"("audit_run_id", "check_key");

-- CreateIndex
CREATE INDEX "provider_runs_audit_run_id_created_at_idx" ON "provider_runs"("audit_run_id", "created_at");

-- CreateIndex
CREATE INDEX "findings_audit_run_id_severity_idx" ON "findings"("audit_run_id", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "findings_audit_run_id_deduplication_key_key" ON "findings"("audit_run_id", "deduplication_key");

-- CreateIndex
CREATE INDEX "evidence_finding_id_idx" ON "evidence"("finding_id");

-- CreateIndex
CREATE INDEX "evidence_call_id_idx" ON "evidence"("call_id");

-- CreateIndex
CREATE INDEX "review_decisions_audit_run_id_created_at_idx" ON "review_decisions"("audit_run_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_audit_run_id_created_at_idx" ON "audit_events"("audit_run_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_call_id_created_at_idx" ON "audit_events"("call_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_event_type_created_at_idx" ON "audit_events"("event_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_deduplication_key_key" ON "outbox_events"("deduplication_key");

-- CreateIndex
CREATE INDEX "outbox_events_status_available_at_idx" ON "outbox_events"("status", "available_at");

-- CreateIndex
CREATE INDEX "outbox_events_aggregate_id_event_type_idx" ON "outbox_events"("aggregate_id", "event_type");

-- AddForeignKey
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_checks" ADD CONSTRAINT "policy_checks_policy_version_id_fkey" FOREIGN KEY ("policy_version_id") REFERENCES "policy_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_policy_version_id_fkey" FOREIGN KEY ("policy_version_id") REFERENCES "policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_replay_of_run_id_fkey" FOREIGN KEY ("replay_of_run_id") REFERENCES "audit_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_results" ADD CONSTRAINT "evaluation_results_audit_run_id_fkey" FOREIGN KEY ("audit_run_id") REFERENCES "audit_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_results" ADD CONSTRAINT "evaluation_results_provider_run_id_fkey" FOREIGN KEY ("provider_run_id") REFERENCES "provider_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_runs" ADD CONSTRAINT "provider_runs_audit_run_id_fkey" FOREIGN KEY ("audit_run_id") REFERENCES "audit_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_audit_run_id_fkey" FOREIGN KEY ("audit_run_id") REFERENCES "audit_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "findings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_audit_run_id_fkey" FOREIGN KEY ("audit_run_id") REFERENCES "audit_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_supersedes_decision_id_fkey" FOREIGN KEY ("supersedes_decision_id") REFERENCES "review_decisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_audit_run_id_fkey" FOREIGN KEY ("audit_run_id") REFERENCES "audit_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Modus invariant enforcement (database level)
-- ---------------------------------------------------------------------------

-- One non-replay audit run per (call, policy version). Replays must set replay_of_run_id.
CREATE UNIQUE INDEX "audit_runs_one_initial_per_call_policy"
  ON "audit_runs" ("call_id", "policy_version_id")
  WHERE "replay_of_run_id" IS NULL;

ALTER TABLE "calls"
  ADD CONSTRAINT "calls_transcript_hash_len" CHECK (char_length(trim("transcript_hash")) = 64),
  ADD CONSTRAINT "calls_request_hash_len" CHECK (char_length(trim("request_hash")) = 64);

ALTER TABLE "policy_versions"
  ADD CONSTRAINT "policy_versions_version_positive" CHECK ("version" > 0);

ALTER TABLE "audit_runs"
  ADD CONSTRAINT "audit_runs_coverage_range" CHECK ("coverage_percent" >= 0 AND "coverage_percent" <= 100),
  ADD CONSTRAINT "audit_runs_mandatory_counts" CHECK ("mandatory_checks_total" >= 0 AND "mandatory_checks_covered" >= 0 AND "mandatory_checks_covered" <= "mandatory_checks_total"),
  ADD CONSTRAINT "audit_runs_attempt_nonnegative" CHECK ("attempt" >= 0),
  -- I1 enforced independently of application code: a PASSED verdict requires 100% coverage.
  ADD CONSTRAINT "audit_runs_passed_requires_full_coverage" CHECK ("verdict" IS DISTINCT FROM 'PASSED' OR "coverage_percent" = 100),
  -- Final execution statuses must carry an explicit compliance verdict.
  ADD CONSTRAINT "audit_runs_final_requires_verdict" CHECK (
    "execution_status" NOT IN ('COMPLETED', 'PARTIAL', 'FAILED') OR "verdict" IS NOT NULL
  );

ALTER TABLE "evidence"
  ADD CONSTRAINT "evidence_offsets_valid" CHECK ("turn_index" >= 0 AND "start_offset" >= 0 AND "end_offset" > "start_offset"),
  ADD CONSTRAINT "evidence_hash_len" CHECK (char_length(trim("content_hash")) = 64);

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_attempts_nonnegative" CHECK ("attempts" >= 0);

-- Published policy versions are immutable. A draft may be published exactly once.
CREATE OR REPLACE FUNCTION modus_prevent_published_policy_version_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PUBLISHED' THEN
      RAISE EXCEPTION 'published policy version % is immutable', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION 'published policy version % is immutable', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER policy_versions_immutable
  BEFORE UPDATE OR DELETE ON "policy_versions"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_published_policy_version_mutation();

-- Checks belonging to a published policy version cannot be inserted, changed, or deleted.
CREATE OR REPLACE FUNCTION modus_prevent_published_policy_check_mutation()
RETURNS trigger AS $$
DECLARE
  parent_status "PolicyVersionStatus";
BEGIN
  SELECT status INTO parent_status
  FROM "policy_versions"
  WHERE id = COALESCE(NEW.policy_version_id, OLD.policy_version_id);

  IF parent_status = 'PUBLISHED' THEN
    RAISE EXCEPTION 'checks of published policy version % are immutable', COALESCE(NEW.policy_version_id, OLD.policy_version_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER policy_checks_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON "policy_checks"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_published_policy_check_mutation();

-- Terminal audit runs cannot be updated or deleted. Replay creates a new run.
CREATE OR REPLACE FUNCTION modus_prevent_terminal_audit_run_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED') THEN
      RAISE EXCEPTION 'terminal audit run % is immutable', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED') THEN
    RAISE EXCEPTION 'terminal audit run % is immutable', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_runs_terminal_immutable
  BEFORE UPDATE OR DELETE ON "audit_runs"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_terminal_audit_run_mutation();

-- Findings, evaluation results, evidence, and provider runs of a terminal run are immutable.
CREATE OR REPLACE FUNCTION modus_run_is_terminal(p_run_id uuid)
RETURNS boolean AS $$
  SELECT execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED')
  FROM "audit_runs" WHERE id = p_run_id;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION modus_prevent_terminal_finding_mutation()
RETURNS trigger AS $$
BEGIN
  IF modus_run_is_terminal(COALESCE(NEW.audit_run_id, OLD.audit_run_id)) THEN
    RAISE EXCEPTION 'findings of terminal audit run % are immutable', COALESCE(NEW.audit_run_id, OLD.audit_run_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER findings_terminal_immutable
  BEFORE UPDATE OR DELETE ON "findings"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_terminal_finding_mutation();

CREATE OR REPLACE FUNCTION modus_prevent_terminal_result_mutation()
RETURNS trigger AS $$
BEGIN
  IF modus_run_is_terminal(COALESCE(NEW.audit_run_id, OLD.audit_run_id)) THEN
    RAISE EXCEPTION 'evaluation results of terminal audit run % are immutable', COALESCE(NEW.audit_run_id, OLD.audit_run_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER evaluation_results_terminal_immutable
  BEFORE UPDATE OR DELETE ON "evaluation_results"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_terminal_result_mutation();

CREATE OR REPLACE FUNCTION modus_prevent_terminal_evidence_mutation()
RETURNS trigger AS $$
DECLARE
  parent_run uuid;
BEGIN
  SELECT audit_run_id INTO parent_run FROM "findings" WHERE id = COALESCE(NEW.finding_id, OLD.finding_id);
  IF parent_run IS NOT NULL AND modus_run_is_terminal(parent_run) THEN
    RAISE EXCEPTION 'evidence of terminal audit run % is immutable', parent_run;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER evidence_terminal_immutable
  BEFORE UPDATE OR DELETE ON "evidence"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_terminal_evidence_mutation();

-- Provider runs are historical records and are append-only.
CREATE OR REPLACE FUNCTION modus_prevent_provider_run_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'provider runs are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER provider_runs_append_only
  BEFORE UPDATE OR DELETE ON "provider_runs"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_provider_run_mutation();

-- Audit events and review decisions are append-only.
CREATE OR REPLACE FUNCTION modus_prevent_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% records are append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_append_only_mutation();

CREATE TRIGGER review_decisions_append_only
  BEFORE UPDATE OR DELETE ON "review_decisions"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_append_only_mutation();

-- Call identity and transcript are immutable; only status may move forward.
CREATE OR REPLACE FUNCTION modus_prevent_call_content_mutation()
RETURNS trigger AS $$
BEGIN
  IF NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.request_hash <> OLD.request_hash
     OR NEW.transcript::text <> OLD.transcript::text
     OR NEW.canonical_transcript <> OLD.canonical_transcript
     OR NEW.transcript_hash <> OLD.transcript_hash
     OR NEW.metadata::text <> OLD.metadata::text
     OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.call_started_at IS DISTINCT FROM OLD.call_started_at
     OR NEW.call_ended_at IS DISTINCT FROM OLD.call_ended_at THEN
    RAISE EXCEPTION 'call transcript and identity fields are immutable';
  END IF;

  IF OLD.status IN ('PERSISTED', 'REJECTED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'terminal call status % cannot change', OLD.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER calls_content_immutable
  BEFORE UPDATE ON "calls"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_call_content_mutation();

-- I6 at commit time: every finding has at least one evidence row or an explicit
-- evidence-unavailable reason. The check is deferred so evidence can be inserted
-- in the same transaction after the finding row.
CREATE OR REPLACE FUNCTION modus_assert_finding_evidence()
RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "evidence" WHERE finding_id = NEW.id)
     AND (NEW.evidence_unavailable_reason IS NULL OR length(trim(NEW.evidence_unavailable_reason)) = 0) THEN
    RAISE EXCEPTION 'finding % requires evidence or an explicit evidence-unavailable reason', NEW.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER findings_require_evidence_or_reason
  AFTER INSERT ON "findings"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION modus_assert_finding_evidence();

-- Outbox identity fields are immutable; status/retry bookkeeping may change.
CREATE OR REPLACE FUNCTION modus_prevent_outbox_identity_mutation()
RETURNS trigger AS $$
BEGIN
  IF NEW.aggregate_type <> OLD.aggregate_type
     OR NEW.aggregate_id <> OLD.aggregate_id
     OR NEW.event_type <> OLD.event_type
     OR NEW.payload::text <> OLD.payload::text
     OR NEW.job_id <> OLD.job_id
     OR NEW.deduplication_key <> OLD.deduplication_key THEN
    RAISE EXCEPTION 'outbox event identity fields are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER outbox_events_identity_immutable
  BEFORE UPDATE ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION modus_prevent_outbox_identity_mutation();
