import { createHash, randomBytes } from 'node:crypto';

/**
 * Token helpers shared by every emailed student link (the application-form link
 * and the payment-receipt link). The raw 256-bit token exists only in the email
 * (URL #fragment); the database keeps only its SHA-256 hash.
 */
export function generateRawToken(): string {
  return randomBytes(32).toString('base64url'); // 43-char base64url
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex'); // 64-char lower hex
}

/** A raw token's shape (base64url, 43 chars) — checked before any DB lookup. */
export const RAW_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function formatExpiry(date: Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(date);
}
