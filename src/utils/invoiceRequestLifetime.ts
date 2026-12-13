/** Stop answering this long before the deadline: the payer needs time to read the invoice. */
export const REQUEST_SAFETY_MARGIN_MS = 10_000;
export const MIN_INVOICE_EXPIRY_SEC = 60;
export const DEFAULT_INVOICE_EXPIRY_SEC = 3600;

export function isRequestOpenAt(expiresAt: number, now: number): boolean {
  return expiresAt - REQUEST_SAFETY_MARGIN_MS > now;
}

/** An invoice with unknown timestamp or expiry counts as payable; the node still refuses a dead one. */
export function isInvoicePayableAt(
  invoice: { timestamp?: number | null; expirySec?: number | null },
  now: number,
): boolean {
  if (invoice.timestamp == null || invoice.expirySec == null) {
    return true;
  }
  return (invoice.timestamp + invoice.expirySec) * 1000 - REQUEST_SAFETY_MARGIN_MS > now;
}

/** Milliseconds until the request stops being answerable; never negative. */
export function msUntilRequestCloses(expiresAt: number, now: number): number {
  return Math.max(0, expiresAt - REQUEST_SAFETY_MARGIN_MS - now);
}

/** The invoice lives as long as the request does, within [MIN, DEFAULT]. */
export function invoiceExpirySec(
  expiresAt: number | null,
  now: number,
  defaultSec: number = DEFAULT_INVOICE_EXPIRY_SEC,
): number {
  if (expiresAt === null) {
    return defaultSec;
  }
  const remainingSec = Math.floor((expiresAt - now) / 1000);
  return Math.min(defaultSec, Math.max(MIN_INVOICE_EXPIRY_SEC, remainingSec));
}

export interface PendingReconciliation<T extends { requestId: string }> {
  pending: T | null;
  /** The request that just left the inbox while it was on screen, if any. */
  closedRequestId: string | null;
}

/**
 * Decides what the card shows after an inbox poll. A request that is still
 * listed, or that is being answered right now, stays on screen untouched.
 */
export function reconcilePending<T extends { requestId: string }>(
  current: T | null,
  listedIds: readonly string[],
  busyRequestId: string | null,
  next: T | null,
): PendingReconciliation<T> {
  if (current === null) {
    return { pending: next, closedRequestId: null };
  }
  if (current.requestId === busyRequestId || listedIds.includes(current.requestId)) {
    return { pending: current, closedRequestId: null };
  }
  return { pending: next, closedRequestId: current.requestId };
}
