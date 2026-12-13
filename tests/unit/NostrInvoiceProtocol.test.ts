import {
  encodeInvoiceMessage,
  isExpired,
  parseInvoiceMessage,
} from '../../src/services/metevo/nostr/invoiceProtocol';
import type { InvoiceMessage } from '../../src/services/metevo/nostr/types';

const REQUEST_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const request: InvoiceMessage = {
  type: 'request',
  requestId: REQUEST_ID,
  amountUsd: 12.5,
  assetId: 'rgb:asset',
  senderNodePubkey: '02' + 'ab'.repeat(32),
  expiresAt: 1_800_000_000_000,
};
const delivered: InvoiceMessage = {
  type: 'answer',
  requestId: REQUEST_ID,
  status: 'delivered',
  invoice: 'lnbcrt1abc',
  paymentHash: HASH,
};
const declined: InvoiceMessage = {
  type: 'answer',
  requestId: REQUEST_ID,
  status: 'declined',
  invoice: null,
  paymentHash: null,
};
const receipt: InvoiceMessage = {
  type: 'receipt',
  requestId: REQUEST_ID,
  status: 'paid',
  paymentHash: HASH,
  preimage: 'c'.repeat(64),
};

describe('invoice protocol', () => {
  it.each([request, delivered, declined, receipt])('round trips %#', (message) => {
    expect(parseInvoiceMessage(encodeInvoiceMessage(message).tags)).toEqual(message);
  });

  it('round trips a request without optional tags', () => {
    const minimal = { ...request, assetId: null, senderNodePubkey: null };
    expect(parseInvoiceMessage(encodeInvoiceMessage(minimal).tags)).toEqual(minimal);
  });

  it('puts the invoice in the content of an answer', () => {
    expect(encodeInvoiceMessage(delivered).content).toContain('lnbcrt1abc');
  });

  it('rejects malformed input', () => {
    const tagsOf = (message: InvoiceMessage) => encodeInvoiceMessage(message).tags;
    const replace = (tags: string[][], name: string, value: string | null) =>
      tags.filter((t) => t[0] !== name).concat(value === null ? [] : [[name, value]]);
    expect(parseInvoiceMessage(null)).toBeNull();
    expect(parseInvoiceMessage([['x']])).toBeNull();
    expect(parseInvoiceMessage([[1]])).toBeNull();
    expect(parseInvoiceMessage(tagsOf({ ...request, requestId: 'short' }))).toBeNull();
    expect(parseInvoiceMessage(tagsOf({ ...request, amountUsd: 0 }))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(request), 'amount', 'abc'))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(request), 'amount', 'Infinity'))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(request), 'expiration', null))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(request), 'metevo', null))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(delivered), 'bolt11', null))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(delivered), 'bolt11', 'bc1xyz'))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(delivered), 'status', 'maybe'))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(receipt), 'preimage', 'zz'))).toBeNull();
    expect(parseInvoiceMessage(replace(tagsOf(receipt), 'status', 'refunded'))).toBeNull();
    expect(
      parseInvoiceMessage(tagsOf(request).map((t) => (t[0] === 'payment' ? ['payment', 'other', REQUEST_ID] : t))),
    ).toBeNull();
  });

  it('detects expiry', () => {
    expect(isExpired(request, request.expiresAt - 1)).toBe(false);
    expect(isExpired(request, request.expiresAt)).toBe(true);
    expect(isExpired(delivered, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});
