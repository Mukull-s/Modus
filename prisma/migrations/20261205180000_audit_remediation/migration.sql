-- DEF-01: distinguish permanent payload/schema failures from transient
-- infrastructure failures. Existing rows default to false so any legacy FAILED
-- rows remain eligible for one reconciler recovery pass.
ALTER TABLE "outbox_events" ADD COLUMN "permanent_failure" BOOLEAN NOT NULL DEFAULT false;

-- DEF-09: lease token owned by the worker attempt that holds locked_at. The
-- retry-lock fallback can only clear the lock when this token still matches,
-- so an old worker can never release a newer worker's claim.
ALTER TABLE "audit_runs" ADD COLUMN "lock_token" UUID;

-- DEF-12: a prior review decision may be superseded at most once. PostgreSQL
-- permits multiple NULLs in a unique index, so decisions that do not supersede
-- anything are unaffected.
CREATE UNIQUE INDEX "review_decisions_supersedes_decision_id_key"
ON "review_decisions"("supersedes_decision_id")
WHERE "supersedes_decision_id" IS NOT NULL;
