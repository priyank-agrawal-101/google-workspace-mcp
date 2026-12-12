import { AppError } from './errors.js';

export function normalizeAddress(value: string): string {
  const split = value.lastIndexOf('@');
  return value.slice(0, split) + '@' + value.slice(split + 1).toLowerCase();
}
export function validateAddress(value: string): string {
  const parts = value.split('@'), local = parts[0] ?? '', domain = parts[1] ?? '';
  if (value.length > 254 || parts.length !== 2 || local.length > 64 || domain.split('.').some(x => x.length > 63) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Use valid bare email addresses; display names, internationalized addresses, and header newlines are not supported.');
  }
  return normalizeAddress(value);
}
