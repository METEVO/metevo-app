import {
  PaymentValidationError,
  assertInvoiceMatchesReview,
  requireExpectedAssetId,
} from '../../src/services/metevo/paymentGuard';

const PAYEE = `02${'a'.repeat(64)}`;
const REVIEWED = { payeePubkey: PAYEE, assetAmountBaseUnits: 100 };
const INVOICE = { payeePubkey: PAYEE, assetId: 'rgb:usdm', assetAmount: 100 };

test('accepts the invoice the user reviewed', () => {
  expect(() => assertInvoiceMatchesReview(INVOICE, REVIEWED, 'rgb:usdm')).not.toThrow();
});

test.each([
  ['destination', { payeePubkey: `03${'b'.repeat(64)}` }],
  ['asset', { assetId: 'rgb:other' }],
  ['amount', { assetAmount: 101 }],
  ['amount', { assetAmount: null }],
])('refuses a different %s', (field, change) => {
  const attempt = () => assertInvoiceMatchesReview({ ...INVOICE, ...change }, REVIEWED, 'rgb:usdm');
  expect(attempt).toThrow(PaymentValidationError);
  expect(attempt).toThrow(field);
});

test('refuses an invoice with no payee when a payee was reviewed', () => {
  expect(() => assertInvoiceMatchesReview({ ...INVOICE, payeePubkey: null }, REVIEWED, 'rgb:usdm')).toThrow('destination');
});

test('refuses an invoice created before the request', () => {
  const reviewed = { ...REVIEWED, notBeforeSec: 1_000 };
  expect(() => assertInvoiceMatchesReview({ ...INVOICE, timestamp: 999 }, reviewed, 'rgb:usdm')).toThrow('creation time');
  expect(() => assertInvoiceMatchesReview({ ...INVOICE, timestamp: null }, reviewed, 'rgb:usdm')).toThrow('creation time');
  expect(() => assertInvoiceMatchesReview({ ...INVOICE, timestamp: 1_000 }, reviewed, 'rgb:usdm')).not.toThrow();
});

test('needs a known asset id for a reviewed payment', () => {
  expect(() => requireExpectedAssetId(null)).toThrow('payment asset is not known');
  expect(() => requireExpectedAssetId('  ')).toThrow('payment asset is not known');
  expect(requireExpectedAssetId('rgb:usdm')).toBe('rgb:usdm');
});
