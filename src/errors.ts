export type ErrorCode =
  | 'AUTH_REQUIRED' | 'AUTH_EXPIRED' | 'INSUFFICIENT_SCOPE' | 'INVALID_ARGUMENT'
  | 'PERMISSION_DENIED' | 'RESOURCE_NOT_FOUND' | 'SEND_DISABLED' | 'DRAFT_DISABLED'
  | 'CREATE_DISABLED' | 'REPLACE_DISABLED' | 'APPEND_DISABLED' | 'CONFIRMATION_REQUIRED' | 'POLICY_DENIED' | 'RATE_LIMITED'
  | 'CONFLICT' | 'OUTCOME_UNKNOWN' | 'GOOGLE_API_ERROR' | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(public readonly code: ErrorCode, message: string, public readonly retryable = false) {
    super(message);
    this.name = 'AppError';
  }
}

export function safeError(error: unknown): AppError {
  return error instanceof AppError ? error : new AppError('INTERNAL_ERROR', 'The operation failed. Check local setup and try again only when the outcome is known.');
}

export function unknownOutcome(): AppError {
  return new AppError('OUTCOME_UNKNOWN', 'Google may have completed this action. Inspect Gmail or the document before retrying; this operation will not be repeated automatically.');
}
