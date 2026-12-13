import {
  MAX_SEEN_RUMORS,
  applyTransition,
  createInvoiceRequestStore,
} from '../../src/services/metevo/nostr/store';
import type { InvoiceRequestRecord, InvoiceRequestState } from '../../src/services/metevo/nostr/types';

let mockFiles: Record<string, string> = {};
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/docs/',
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => { mockFiles[to] = mockFiles[from]; delete mockFiles[from]; }),
  getInfoAsync: jest.fn(async (path: string) => ({ exists: path in mockFiles })),
  readAsStringAsync: jest.fn(async (path: string) => mockFiles[path]),
  writeAsStringAsync: jest.fn(async (path: string, value: string) => { mockFiles[path] = value; }),
}));

function record(overrides: Partial<InvoiceRequestRecord> = {}): InvoiceRequestRecord {
  return {
    requestId: 'r1',
    role: 'outgoing',
    state: 'requested',
    counterpartNostrPubkey: 'ab'.repeat(32),
    counterpartNodePubkey: null,
    amountUsd: 5,
    assetId: null,
    expiresAt: 2_000_000_000_000,
    invoice: null,
    paymentHash: null,
    updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => { mockFiles = {}; });

const LEGAL: Array<[InvoiceRequestState, InvoiceRequestState]> = [
  ['requested', 'answered'], ['requested', 'declined'], ['requested', 'expired'], ['requested', 'failed'],
  ['answered', 'paying'], ['answered', 'declined'], ['answered', 'expired'], ['answered', 'failed'],
  ['paying', 'paid'], ['paying', 'failed'],
];
const ILLEGAL: Array<[InvoiceRequestState, InvoiceRequestState]> = [
  ['requested', 'paying'], ['requested', 'paid'], ['answered', 'requested'], ['paying', 'answered'],
  ['paying', 'declined'], ['paid', 'failed'], ['declined', 'answered'], ['expired', 'paying'], ['failed', 'requested'],
];

test.each(LEGAL)('%s -> %s is legal', (from, to) => {
  const next = applyTransition(record({ state: from }), to, { paymentHash: 'h' }, 99);
  expect(next).toMatchObject({ state: to, paymentHash: 'h', updatedAt: 99 });
});

test.each(ILLEGAL)('%s -> %s throws', (from, to) => {
  expect(() => applyTransition(record({ state: from }), to)).toThrow(/Illegal/);
});

test('same-state transition is a no-op that ignores the patch', () => {
  const original = record({ state: 'answered' });
  expect(applyTransition(original, 'answered', { invoice: 'x' })).toBe(original);
});

test('store persists across instances and transitions are saved', async () => {
  const store = createInvoiceRequestStore();
  await store.save(record());
  const updated = await store.transition('r1', 'answered', { invoice: 'lnbc1' });
  expect(updated.invoice).toBe('lnbc1');

  const reopened = createInvoiceRequestStore();
  expect(await reopened.get('r1')).toMatchObject({ state: 'answered', invoice: 'lnbc1' });
  expect(await reopened.list()).toHaveLength(1);
  expect(JSON.parse(mockFiles['/docs/invoice-requests.json']).version).toBe(1);
});

test('repeating a transition does not change the stored record', async () => {
  const store = createInvoiceRequestStore();
  await store.save(record({ state: 'paying' }));
  const first = await store.transition('r1', 'paid');
  const second = await store.transition('r1', 'paid');
  expect(second).toEqual(first);
});

test('save rejects a record that regresses an existing state', async () => {
  const store = createInvoiceRequestStore();
  await store.save(record({ state: 'paid' }));
  await expect(store.save(record({ state: 'requested' }))).rejects.toThrow(/Illegal/);
  expect((await store.get('r1'))?.state).toBe('paid');
});

test('transition on an unknown request throws', async () => {
  await expect(createInvoiceRequestStore().transition('nope', 'answered')).rejects.toThrow(/Unknown/);
});

test('duplicate rumor ids are detected and persisted', async () => {
  const store = createInvoiceRequestStore();
  expect(await store.markRumorSeen('rumor-1')).toBe(true);
  expect(await store.markRumorSeen('rumor-1')).toBe(false);
  expect(await createInvoiceRequestStore().markRumorSeen('rumor-1')).toBe(false);
});

test('seen rumor set is bounded to the most recent ids', async () => {
  const store = createInvoiceRequestStore();
  for (let i = 0; i < MAX_SEEN_RUMORS + 5; i += 1) {
    await store.markRumorSeen(`rumor-${i}`);
  }
  expect(JSON.parse(mockFiles['/docs/invoice-requests.json']).seenRumors).toHaveLength(MAX_SEEN_RUMORS);
  expect(await store.markRumorSeen('rumor-0')).toBe(true);
});

test('a corrupt file is not silently replaced', async () => {
  mockFiles['/docs/invoice-requests.json'] = '{broken';
  const store = createInvoiceRequestStore();
  await expect(store.list()).rejects.toThrow(/corrupt/);
  await expect(store.markRumorSeen('rumor-1')).rejects.toThrow(/corrupt/);
  expect(mockFiles['/docs/invoice-requests.json']).toBe('{broken');
});
