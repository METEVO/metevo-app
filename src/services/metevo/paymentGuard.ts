/**
 * Payment-boundary guards shared by every wallet runtime (Node tooling,
 * the app bundle and the Bare worklet). This module must stay free of
 * wallet-runtime imports: it is bundled into the React Native app, where
 * the WDK module resolves to a Node-only binding.
 */

/** Thrown before a proposal reaches the node: nothing was submitted and no
 * funds moved, so callers must not treat this as an ambiguous outcome. */
export class PaymentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentValidationError';
  }
}

/** Lightning invoices carry an "ln" human-readable prefix; anything else is
 * not payable and is rejected before the node is touched. */
const BOLT11_INVOICE_PATTERN = /^ln[a-z0-9]{6,}/i;

export function assertPayableInvoice(invoice: string): void {
  if (!BOLT11_INVOICE_PATTERN.test(invoice)) {
    throw new PaymentValidationError(
      'the proposal is not a payable lightning invoice; nothing was submitted',
    );
  }
}

/** What the user reviewed and confirmed, before any invoice is trusted. */
export interface ReviewedPayment {
  /** The contact's node pubkey; null when the payer has no addressable node. */
  payeePubkey: string | null;
  assetAmountBaseUnits: number;
  /** Unix seconds: an invoice created earlier was not made for this request. */
  notBeforeSec?: number;
}

/** The decoded bolt11 fields the payment boundary checks. */
export interface DecodedInvoiceView {
  paymentHash?: string | null;
  amountMsat?: number | null;
  payeePubkey: string | null;
  assetId: string | null;
  assetAmount: number | null;
  /** Creation time, unix seconds. */
  timestamp?: number | null;
  /** Seconds the invoice stays payable after its creation time. */
  expirySec?: number | null;
}

/**
 * The relay (or any third party) supplies the invoice, so the node must only
 * pay one that matches what the user saw. Returns the first mismatched field,
 * or null when the invoice is the reviewed payment. A missing asset amount is
 * a mismatch: a zero-amount invoice cannot satisfy a fixed-amount review.
 */
export function describeInvoiceMismatch(
  decoded: DecodedInvoiceView,
  reviewed: ReviewedPayment,
  expectedAssetId: string | null,
): 'destination' | 'asset' | 'amount' | 'creation time' | null {
  const payee = decoded.payeePubkey?.toLowerCase() ?? null;
  const wanted = reviewed.payeePubkey?.toLowerCase() ?? null;
  if (wanted !== null && payee !== wanted) {
    // Fail closed: a reviewed destination that the invoice does not name is
    // not the payment the user confirmed.
    return 'destination';
  }
  if (expectedAssetId !== null && decoded.assetId !== expectedAssetId) {
    return 'asset';
  }
  if (
    decoded.assetAmount === null ||
    decoded.assetAmount !== reviewed.assetAmountBaseUnits
  ) {
    return 'amount';
  }
  if (
    reviewed.notBeforeSec !== undefined &&
    (decoded.timestamp == null || decoded.timestamp < reviewed.notBeforeSec)
  ) {
    return 'creation time';
  }
  return null;
}

export function assertInvoiceMatchesReview(
  decoded: DecodedInvoiceView,
  reviewed: ReviewedPayment,
  expectedAssetId: string | null,
): void {
  const mismatch = describeInvoiceMismatch(decoded, reviewed, expectedAssetId);
  if (mismatch !== null) {
    throw new PaymentValidationError(
      `the invoice ${mismatch} does not match the reviewed payment; nothing was submitted`,
    );
  }
}

/**
 * A reviewed payment must know which asset it reviews. With a null id
 * the asset check in describeInvoiceMismatch would be skipped, so fail closed
 * before the invoice reaches the node.
 */
export function requireExpectedAssetId(assetId: string | null): string {
  if (assetId === null || assetId.trim().length === 0) {
    throw new PaymentValidationError(
      'the payment asset is not known to this wallet; nothing was submitted',
    );
  }
  return assetId;
}

/**
 * The in-person receiver serves its own invoice, so the invoice must pay the
 * node that offered it. One addressed to another node is not the receiver's,
 * and one that names no payee cannot be checked: both are refused rather than
 * paid blind.
 */
export function invoicePaysAnotherNode(
  decoded: DecodedInvoiceView,
  nodePubkey: string,
): boolean {
  const payee = decoded.payeePubkey?.toLowerCase() ?? null;
  return payee === null || payee !== nodePubkey.toLowerCase();
}

/** Network settlement status per the design rules: pending is not success,
 * failed requires a confirmed failure, and no match stays unknown. */export type MetevoPaymentStatus = 'pending' | 'settled' | 'failed' | 'unknown';

/** Minimal structural view of an unlocked wallet account. */
interface PaymentQueryingAccount {
  sync(): Promise<unknown>;
  listPayments(): Promise<unknown>;
}

export async function getPaymentStatus(
  account: PaymentQueryingAccount,
  paymentHash: string,
): Promise<MetevoPaymentStatus> {
  if (paymentHash.length === 0) {
    return 'unknown';
  }
  await account.sync();
  const payments = await account.listPayments();
  const list = Array.isArray(payments)
    ? payments
    : (payments as Record<string, unknown>)?.payments;
  if (!Array.isArray(list)) {
    return 'unknown';
  }
  const match = list.find((entry: unknown) => {
    const hash = String(
      (entry as Record<string, unknown>)?.payment_hash ??
        (entry as Record<string, unknown>)?.paymentHash ??
        '',
    ).toLowerCase();
    return hash === paymentHash.toLowerCase();
  });
  if (match === undefined) {
    return 'unknown';
  }
  const status = String((match as Record<string, unknown>)?.status ?? 'Pending');
  if (status === 'Succeeded') {
    return 'settled';
  }
  if (status === 'Failed') {
    return 'failed';
  }
  return 'pending';
}

/** Normalize the wallet SDK's decoded BOLT11 without inventing missing fields. */
export function decodedInvoiceView(value: unknown): DecodedInvoiceView {
  const raw = value as Record<string, unknown> | null;
  const text = (snake: string, camel: string): string | null => {
    const item = raw?.[snake] ?? raw?.[camel];
    return typeof item === 'string' && item.length > 0 ? item : null;
  };
  const integer = (snake: string, camel: string): number | null => {
    const item = raw?.[snake] ?? raw?.[camel];
    return typeof item === 'number' && Number.isSafeInteger(item) ? item : null;
  };
  return { paymentHash: text('payment_hash', 'paymentHash'), amountMsat: integer('amt_msat', 'amountMsat'),
    payeePubkey: text('payee_pubkey', 'payeePubkey'), assetId: text('asset_id', 'assetId'),
    assetAmount: integer('asset_amount', 'assetAmount'), timestamp: integer('timestamp', 'timestamp'),
    expirySec: integer('expiry_sec', 'expirySec') };
}

export function assertRgbReceiveRequest(assetId: string, amount: number): void {
  if (!assetId.trim() || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new PaymentValidationError('RGB receive requires an asset and a positive safe integer amount');
  }
}
