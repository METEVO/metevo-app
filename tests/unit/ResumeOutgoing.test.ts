import {
  prepareOutgoingResume,
  selectRecordsToExpire,
  selectResumableRecord,
} from '../../src/services/metevo/nostr/resumeOutgoing';
import type { InvoiceRequestRecord } from '../../src/services/metevo/nostr/types';
import { isInvoicePayableAt } from '../../src/utils/invoiceRequestLifetime';

const NOW = 1_800_000_000_000;

function record(overrides: Partial<InvoiceRequestRecord>): InvoiceRequestRecord {
  return {
    requestId: 'r1',
    role: 'outgoing',
    state: 'answered',
    counterpartNostrPubkey: 'n'.repeat(64),
    counterpartNodePubkey: '02' + 'b'.repeat(64),
    amountUsd: 5,
    assetId: null,
    expiresAt: NOW + 60_000,
    invoice: 'lnbcrt1invoice',
    paymentHash: 'hash',
    updatedAt: NOW - 1000,
    ...overrides,
  };
}

describe('selectResumableRecord', () => {
  it('maps each open state to the stage it reopens in', () => {
    expect(selectResumableRecord([record({ state: 'answered' })], NOW, null)?.kind).toBe('review');
    expect(selectResumableRecord([record({ state: 'requested', invoice: null })], NOW, null)?.kind).toBe('waiting');
    expect(selectResumableRecord([record({ state: 'paying' })], NOW, null)?.kind).toBe('check-status');
  });

  it('picks the newest actionable record', () => {
    const older = record({ requestId: 'old', updatedAt: NOW - 5000 });
    const newer = record({ requestId: 'new', updatedAt: NOW - 100 });
    const finished = record({ requestId: 'done', state: 'paid', updatedAt: NOW });
    expect(selectResumableRecord([older, finished, newer], NOW, null)?.record.requestId).toBe('new');
  });

  it('skips answered and requested records past the safety margin but keeps paying ones', () => {
    const lapsed = { expiresAt: NOW + 5000 };
    expect(selectResumableRecord([record({ ...lapsed, state: 'answered' })], NOW, null)).toBeNull();
    expect(selectResumableRecord([record({ ...lapsed, state: 'requested', invoice: null })], NOW, null)).toBeNull();
    expect(selectResumableRecord([record({ ...lapsed, state: 'paying' })], NOW, null)?.kind).toBe('check-status');
  });

  it('ignores incoming records, terminal states and an answered record without invoice', () => {
    expect(selectResumableRecord([record({ role: 'incoming' })], NOW, null)).toBeNull();
    expect(selectResumableRecord([record({ state: 'failed' }), record({ state: 'declined' })], NOW, null)).toBeNull();
    expect(selectResumableRecord([record({ invoice: null })], NOW, null)).toBeNull();
  });

  it('never resumes a record of another asset', () => {
    expect(selectResumableRecord([record({ assetId: 'rgb:other' })], NOW, 'rgb:active')).toBeNull();
    expect(selectResumableRecord([record({ assetId: 'rgb:active' })], NOW, 'rgb:active')?.kind).toBe('review');
    expect(selectResumableRecord([record({ assetId: null })], NOW, 'rgb:active')?.kind).toBe('review');
  });
});

describe('selectRecordsToExpire', () => {
  it('returns only lapsed open outgoing records', () => {
    const lapsed = { expiresAt: NOW + 1000 };
    const records = [
      record({ requestId: 'a', state: 'requested', ...lapsed }),
      record({ requestId: 'b', state: 'answered', ...lapsed }),
      record({ requestId: 'c', state: 'paying', ...lapsed }),
      record({ requestId: 'd', state: 'answered' }),
      record({ requestId: 'e', state: 'requested', role: 'incoming', ...lapsed }),
    ];
    expect(selectRecordsToExpire(records, NOW).map((r) => r.requestId)).toEqual(['a', 'b']);
  });
});

describe('prepareOutgoingResume', () => {
  it('expires lapsed records, then resolves the contact name of the one to resume', async () => {
    const service = {
      listOutgoing: jest.fn(async () => [
        record({ requestId: 'lapsed', expiresAt: NOW + 1000, updatedAt: NOW }),
        record({ requestId: 'live', updatedAt: NOW - 10 }),
      ]),
      expireRequest: jest.fn(async () => undefined),
    };
    const payload = await prepareOutgoingResume({
      service,
      findContactNameByNodePubkey: async () => 'Bob',
      now: () => NOW,
      activeAssetId: null,
    });
    expect(service.expireRequest).toHaveBeenCalledTimes(1);
    expect(service.expireRequest).toHaveBeenCalledWith('lapsed');
    expect(payload?.resumeOutgoing).toMatchObject({ kind: 'review', requestId: 'live', recipient: 'Bob', amountUsd: 5 });
  });

  it('returns null and never throws when the store fails', async () => {
    const service = { listOutgoing: jest.fn(async () => { throw new Error('disk'); }), expireRequest: jest.fn() };
    await expect(
      prepareOutgoingResume({ service, findContactNameByNodePubkey: async () => null, now: () => NOW, activeAssetId: null }),
    ).resolves.toBeNull();
  });
});

describe('isInvoicePayableAt', () => {
  it('uses the invoice own expiry with the safety margin', () => {
    const timestamp = NOW / 1000;
    expect(isInvoicePayableAt({ timestamp, expirySec: 3600 }, NOW)).toBe(true);
    expect(isInvoicePayableAt({ timestamp, expirySec: 3600 }, NOW + 3_595_000)).toBe(false);
    expect(isInvoicePayableAt({ timestamp: null, expirySec: null }, NOW)).toBe(true);
  });
});
