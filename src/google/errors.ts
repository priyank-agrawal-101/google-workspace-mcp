import { AppError, unknownOutcome } from '../errors.js';

interface ProviderFailure { code?: string | number; response?: { status?: number; data?: { error?: { status?: string; message?: string; errors?: { reason?: string }[] } }; headers?: { get?(key: string): string | null } } }
export function googleError(error: unknown, write = false): AppError {
  if (error instanceof AppError) return error;
  const e = (error ?? {}) as ProviderFailure;
  const status = e.response?.status;
  const reason = e.response?.data?.error?.errors?.[0]?.reason;
  if (status === 401) return new AppError('AUTH_EXPIRED', 'Google authorization expired or was revoked. Reconnect the account.');
  if (status === 403 && ['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'].includes(reason ?? '')) return new AppError('INSUFFICIENT_SCOPE', 'Reconnect with the scope required for this capability.');
  if (status === 403 && ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason ?? '')) return new AppError('RATE_LIMITED', 'Google rate limit exceeded. Wait before retrying a known failed operation.', !write);
  if (status === 403) return new AppError('PERMISSION_DENIED', 'Google denied access. Check account permissions and enabled APIs.');
  if (status === 404) return new AppError('RESOURCE_NOT_FOUND', 'Document or resource was not found or is not accessible.');
  if (status === 409 || status === 412) return new AppError('CONFLICT', 'Google rejected a concurrent edit or revision mismatch. Inspect the document before a new action.');
  if (status === 400 && /revision.*(?:match|current|invalid)|(?:match|invalid).*revision/i.test(e.response?.data?.error?.message ?? '')) {
    return new AppError('CONFLICT', 'Document revision changed. Inspect the document before authorizing a new append.');
  }
  if (status === 400) return new AppError('INVALID_ARGUMENT', 'Google rejected the request. Check inputs and, for Docs, the current revision and tab.');
  if (status === 429) return new AppError('RATE_LIMITED', 'Google rate limit exceeded. Wait before retrying a known failed operation.', !write);
  if (write) return unknownOutcome();
  return new AppError('GOOGLE_API_ERROR', 'Google request failed or timed out.', status === undefined || status >= 500);
}

export async function safeRead<T>(call: (remainingMs: number) => Promise<T>, timeoutMs: number, sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    try { return await call(Math.max(1, deadline - Date.now())); }
    catch (e) {
      const normalized = googleError(e);
      if (!normalized.retryable || attempt >= 2) throw normalized;
      const raw = e as ProviderFailure;
      const retryAfter = raw.response?.headers?.get?.('retry-after');
      const parsed = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : 0;
      const delay = Math.max(100 * 2 ** attempt + Math.floor(Math.random() * 100), parsed || 0);
      if (Date.now() + delay >= deadline) throw normalized;
      await sleep(delay);
    }
  }
}
