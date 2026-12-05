/**
 * Reproducible mock-provider benchmark. It measures this machine's local run
 * against the HTTP API and the mock semantic provider only. These numbers are
 * not production capacity, and they are not accuracy metrics.
 */

const API_BASE = (process.env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const API = `${API_BASE}/api/v1`;
const TOTAL = Number(process.env.BENCHMARK_CALLS ?? '100');
const CONCURRENCY = Number(process.env.BENCHMARK_CONCURRENCY ?? '10');
const WAIT_SECONDS = Number(process.env.BENCHMARK_WAIT_SECONDS ?? '300');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${path} -> ${response.status}: ${text.slice(0, 300)}`);
  }
  return { status: response.status, body: JSON.parse(text) as T };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function summary(values: number[]): { count: number; p50: number; p95: number; p99: number } {
  return {
    count: values.length,
    p50: Math.round(percentile(values, 50)),
    p95: Math.round(percentile(values, 95)),
    p99: Math.round(percentile(values, 99)),
  };
}

const compliantTurns = [
  { speaker: 'AGENT', text: 'Hello, this call may be recorded for quality and training purposes. How can I help?' },
  { speaker: 'CUSTOMER', text: 'I am checking the status of my application.' },
  { speaker: 'AGENT', text: 'I can review the submitted information and explain the next steps.' },
  { speaker: 'CUSTOMER', text: 'Thank you.' },
];

async function main(): Promise<void> {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ingestionLatencies: number[] = [];
  const endToEndLatencies: number[] = [];
  const audits: Array<{ auditId: string; submittedAt: number }> = [];
  let failedIngestions = 0;

  const startedAll = Date.now();
  let next = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const index = next++;
      if (index >= TOTAL) return;
      const started = Date.now();
      try {
        const { body } = await request<{ auditRuns: Array<{ id: string }> }>('/calls', {
          method: 'POST',
          headers: { 'idempotency-key': `bench-${runId}-${index}` },
          body: JSON.stringify({
            source: 'benchmark',
            sourceReference: `bench-${runId}-${index}`,
            metadata: { benchmark: true, index },
            transcript: { turns: compliantTurns },
          }),
        });
        ingestionLatencies.push(Date.now() - started);
        const auditId = body.auditRuns[0]?.id;
        if (auditId) audits.push({ auditId, submittedAt: started });
        else failedIngestions += 1;
      } catch {
        failedIngestions += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, () => worker()));
  const ingestionElapsed = Date.now() - startedAll;

  const verdicts: Record<string, number> = {};
  let unfinished = 0;
  const deadline = Date.now() + WAIT_SECONDS * 1000;

  while (audits.length > 0 && Date.now() < deadline) {
    let pending = 0;
    for (const entry of audits) {
      if (entry.submittedAt < 0) continue;
      try {
        const { body } = await request<{ audit: { executionStatus: string; verdict: string | null } }>(
          `/audits/${entry.auditId}`,
        );
        if (['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(body.audit.executionStatus)) {
          endToEndLatencies.push(Date.now() - entry.submittedAt);
          const verdict = body.audit.verdict ?? 'NONE';
          verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
          entry.submittedAt = -1;
        } else {
          pending += 1;
        }
      } catch {
        pending += 1;
      }
    }
    if (pending === 0) break;
    await sleep(1_000);
  }

  unfinished = audits.filter((entry) => entry.submittedAt >= 0).length;
  const elapsed = Date.now() - startedAll;

  console.log('Mock-provider benchmark (local HTTP API + worker + PostgreSQL + Redis)');
  console.log(`Submitted: ${TOTAL}, concurrency: ${CONCURRENCY}, failed ingestions: ${failedIngestions}, unfinished audits: ${unfinished}`);
  console.log(`Ingestion: ${JSON.stringify(summary(ingestionLatencies))} ms over ${ingestionElapsed} ms`);
  console.log(`End-to-end audit: ${JSON.stringify(summary(endToEndLatencies))} ms`);
  console.log(`Observed end-to-end throughput for completed audits: ${(endToEndLatencies.length / (elapsed / 1000)).toFixed(2)} audits/s`);
  console.log(`Verdict distribution: ${JSON.stringify(verdicts)}`);
  console.log('These mock-provider numbers are not production capacity or accuracy claims.');

  if (failedIngestions > 0 || unfinished > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
