export interface ApiErrorDetail {
  path?: string;
  message: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: ApiErrorDetail[];
  readonly recoveryHint?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: ApiErrorDetail[],
    recoveryHint?: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
    this.recoveryHint = recoveryHint;
  }
}

const API_BASE = '/api/v1';
const DEFAULT_TIMEOUT_MS = 15_000;

function recoveryHintForStatus(status: number, code: string): string {
  if (status === 0 || code === 'NETWORK_ERROR') {
    return 'Check your network connection and verify the Modus API container is running, then retry.';
  }
  if (code === 'REQUEST_TIMEOUT') {
    return 'The request timed out before the server responded. Retry or check backend health.';
  }
  if (status === 400 || code === 'VALIDATION_ERROR' || code === 'INVALID_JSON') {
    return 'Review the highlighted fields and try again. No changes were saved.';
  }
  if (status === 401 || status === 403) {
    return 'Verify your credentials or permissions before retrying.';
  }
  if (status === 404 || code === 'NOT_FOUND') {
    return 'The requested record could not be found. Return to the list and refresh.';
  }
  if (code === 'IDEMPOTENCY_CONFLICT') {
    return 'Generate a new idempotency key or resubmit the original payload. The conflicting payload was not saved.';
  }
  if (code === 'REVIEW_SUPERSESSION_CONFLICT') {
    return 'Another reviewer updated this decision first. Refresh the queue to inspect the latest decision.';
  }
  if (status === 409) {
    return 'The resource state changed or conflicts with an existing record. Refresh and try again.';
  }
  if (status === 429) {
    return 'Too many requests were sent. Wait briefly and retry.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'The backend API or a core dependency (PostgreSQL/Redis) is temporarily unavailable. Check System Health and retry.';
  }
  return 'The action did not complete. Retry or inspect System Health.';
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = init;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...fetchInit,
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(fetchInit.headers ?? {}),
      },
    });
  } catch (err) {
    window.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    const isExternalAbort = externalSignal?.aborted === true;
    if (isExternalAbort) {
      throw err;
    }
    const isTimeout = err instanceof Error && (err.name === 'AbortError' || err.message === 'timeout');
    const code = isTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR';
    const message = isTimeout
      ? 'The API request timed out after 15 seconds.'
      : 'Unable to reach the Modus API.';
    throw new ApiClientError(0, code, message, undefined, undefined, recoveryHintForStatus(0, code));
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }

  const text = await response.text();
  const responseRequestId = response.headers.get('x-request-id') ?? undefined;
  let parsed: unknown = {};
  let parseFailed = false;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parseFailed = true;
    }
  }

  if (!response.ok) {
    const envelope = (
      parsed as {
        error?: { code?: string; message?: string; details?: ApiErrorDetail[]; requestId?: string };
      }
    )?.error;
    const code = envelope?.code ?? `HTTP_${response.status}`;
    const fallbackMessage =
      response.status === 502 || response.status === 504
        ? 'Backend API gateway could not reach the Modus server.'
        : `Request failed with status ${response.status}.`;
    const message = envelope?.message ?? fallbackMessage;
    const requestId = envelope?.requestId ?? responseRequestId;
    throw new ApiClientError(
      response.status,
      code,
      message,
      requestId,
      envelope?.details,
      recoveryHintForStatus(response.status, code),
    );
  }

  if (parseFailed) {
    throw new ApiClientError(
      response.status,
      'MALFORMED_RESPONSE',
      'The server returned a non-JSON response payload.',
      responseRequestId,
      undefined,
      'Verify the API proxy configuration and check System Health.',
    );
  }

  return parsed as T;
}

export function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}
