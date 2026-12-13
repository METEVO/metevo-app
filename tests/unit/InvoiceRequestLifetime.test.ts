import {
  REQUEST_SAFETY_MARGIN_MS,
  invoiceExpirySec,
  isRequestOpenAt,
  msUntilRequestCloses,
  reconcilePending,
} from '../../src/utils/invoiceRequestLifetime';

const NOW = 1_800_000_000_000;

describe('request lifetime', () => {
  it('is open only while more than the safety margin remains', () => {
    expect(isRequestOpenAt(NOW + REQUEST_SAFETY_MARGIN_MS + 1, NOW)).toBe(true);
    expect(isRequestOpenAt(NOW + REQUEST_SAFETY_MARGIN_MS, NOW)).toBe(false);
    expect(isRequestOpenAt(NOW - 1, NOW)).toBe(false);
  });

  it('counts down to the close time and never goes negative', () => {
    expect(msUntilRequestCloses(NOW + 30_000, NOW)).toBe(20_000);
    expect(msUntilRequestCloses(NOW, NOW)).toBe(0);
  });
});

describe('invoiceExpirySec', () => {
  it('follows the remaining request lifetime', () => {
    expect(invoiceExpirySec(NOW + 300_000, NOW)).toBe(300);
  });
  it('never goes below one minute', () => {
    expect(invoiceExpirySec(NOW + 5_000, NOW)).toBe(60);
    expect(invoiceExpirySec(NOW - 5_000, NOW)).toBe(60);
  });
  it('never exceeds the default lifetime', () => {
    expect(invoiceExpirySec(NOW + 10_000_000, NOW)).toBe(3600);
  });
  it('uses the default without a deadline', () => {
    expect(invoiceExpirySec(null, NOW)).toBe(3600);
  });
});

describe('reconcilePending', () => {
  const current = { requestId: 'a' };
  const next = { requestId: 'b' };

  it('keeps a request that is still listed', () => {
    expect(reconcilePending(current, ['a', 'b'], null, next)).toEqual({ pending: current, closedRequestId: null });
  });
  it('keeps a request that is being answered even if it left the list', () => {
    expect(reconcilePending(current, ['b'], 'a', next)).toEqual({ pending: current, closedRequestId: null });
  });
  it('reports a delisted request as closed and moves on', () => {
    expect(reconcilePending(current, ['b'], null, next)).toEqual({ pending: next, closedRequestId: 'a' });
    expect(reconcilePending(current, [], null, null)).toEqual({ pending: null, closedRequestId: 'a' });
  });
  it('takes the next request when nothing is on screen', () => {
    expect(reconcilePending(null, ['b'], null, next)).toEqual({ pending: next, closedRequestId: null });
  });
});
