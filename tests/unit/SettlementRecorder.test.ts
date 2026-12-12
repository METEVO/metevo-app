import {
  recordWhenSettled,
  resumePendingSettlements,
} from '../../src/services/metevo/settlementRecorder';

const mockRecord = jest.fn();
let mockFiles: Record<string, string> = {};
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/docs/',
  getInfoAsync: jest.fn(async (path: string) => ({ exists: path in mockFiles })),
  readAsStringAsync: jest.fn(async (path: string) => mockFiles[path]),
  writeAsStringAsync: jest.fn(async (path: string, value: string) => {
    mockFiles[path] = value;
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    if (!(from in mockFiles)) throw new Error(`missing ${from}`);
    mockFiles[to] = mockFiles[from];
    delete mockFiles[from];
  }),
}));
jest.mock('../../src/services/metevo/paymentJournal', () => ({
  recordSettledPayment: (entry: unknown) => mockRecord(entry),
}));
jest.mock('../../src/config/env', () => ({ ENV: { EXPO_PUBLIC_WALLET_MODE: 'wdk' } }));

const ENTRY = { direction: 'received', amountUsdm: 1, counterparty: null, channel: 'remote' } as const;
const pendingFile = () => JSON.parse(mockFiles['/docs/pending-settlements.json'] ?? '[]');

beforeEach(() => {
  jest.useFakeTimers();
  mockRecord.mockReset();
  mockFiles = {};
});
afterEach(() => jest.useRealTimers());

test('records a payment that settles later, riding out a node error', async () => {
  const check = jest
    .fn()
    .mockResolvedValueOnce('pending')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue('settled');

  const done = recordWhenSettled({ paymentHash: 'AB', walletKey: 'node', check, entry: ENTRY });
  await jest.advanceTimersByTimeAsync(10_000);
  await done;

  expect(mockRecord).toHaveBeenCalledWith({ ...ENTRY, demo: false, paymentKey: 'wdk:node:received:ab' });
  expect(pendingFile()).toEqual([]);
});

test('tracks one payment once and records nothing when it fails', async () => {
  const check = jest.fn().mockResolvedValueOnce('pending').mockResolvedValue('failed');
  const payment = { paymentHash: 'cd', walletKey: 'node', check, entry: ENTRY };

  const done = recordWhenSettled(payment);
  await jest.advanceTimersByTimeAsync(0);
  await recordWhenSettled(payment);
  await jest.advanceTimersByTimeAsync(5_000);
  await done;

  expect(check).toHaveBeenCalledTimes(2);
  expect(mockRecord).not.toHaveBeenCalled();
});

test('a payment saved by a closed app is recorded at the next start', async () => {
  mockFiles['/docs/pending-settlements.json'] = JSON.stringify([
    { paymentKey: 'wdk:node:sent:ef', paymentHash: 'ef', startedAt: Date.now(), entry: { ...ENTRY, direction: 'sent' } },
  ]);

  await resumePendingSettlements(jest.fn().mockResolvedValue('settled'));

  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ paymentKey: 'wdk:node:sent:ef', direction: 'sent' }));
  expect(pendingFile()).toEqual([]);
});

test('rotates a corrupt file and ignores malformed rows', async () => {
  mockFiles['/docs/pending-settlements.json'] = '{not json';
  await resumePendingSettlements(jest.fn().mockResolvedValue('settled'));
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockFiles['/docs/pending-settlements.json.corrupt']).toBe('{not json');

  mockFiles['/docs/pending-settlements.json'] = JSON.stringify([
    { paymentKey: 'wdk:node:sent:01', paymentHash: '01', startedAt: Date.now(), entry: { ...ENTRY, direction: 'sent' } },
    { paymentKey: 'wdk:node:sent:02', paymentHash: '02', startedAt: 'yesterday', entry: ENTRY },
    { nope: true },
  ]);
  await resumePendingSettlements(jest.fn().mockResolvedValue('settled'));
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ paymentKey: 'wdk:node:sent:01' }));
});
