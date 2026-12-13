import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';

const mockCheck = jest.fn();
const mockSubmit = jest.fn();
const mockDecode = jest.fn();
const mockMarkPaying = jest.fn(async () => undefined);
const mockMarkFailed = jest.fn(async () => undefined);
const mockReceipt = jest.fn(async () => undefined);
const mockPoll = jest.fn();
const mockRequestInvoice = jest.fn();
const mockJournal = jest.fn(async (..._args: unknown[]) => {});

jest.mock('../../src/config/env', () => {
  const actual = jest.requireActual('../../src/config/env');
  return { ENV: { ...actual.ENV, EXPO_PUBLIC_WALLET_MODE: 'remote', EXPO_PUBLIC_INVOICE_TRANSPORT: 'nostr' } };
});
jest.mock('../../src/hooks/useWalletSession', () => ({
  useWalletSession: () => ({
    wallet: { nodePubkey: 'wallet', balanceUsdmBaseUnits: 10000000000 },
    submitPayment: mockSubmit,
    checkPayment: mockCheck,
    decodeInvoice: mockDecode,
  }),
}));
jest.mock('../../src/hooks/useTransferWatcher', () => ({ useTransferWatcher: () => ({ watchPayment: jest.fn(async () => ({ status: 'unknown' })) }) }));
jest.mock('../../src/services/metevo/paymentJournal', () => ({ recordSettledPayment: (...a: unknown[]) => mockJournal(...a) }));
jest.mock('../../src/services/metevo/settlementRecorder', () => ({
  recordWhenSettled: jest.fn(),
  startSettlementTracking: jest.fn(async () => ({ settled: Promise.resolve() })),
}));
jest.mock('../../src/services/metevo/contacts', () => ({ findContactByName: jest.fn(), isValidNodePubkey: jest.fn() }));
jest.mock('../../src/services/metevo/relayClient', () => ({ loadRelayClient: jest.fn() }));
jest.mock('../../src/services/metevo/tacton', () => ({ playTacton: jest.fn() }));
jest.mock('../../src/utils/speaker', () => ({ speakEnglish: jest.fn(), announceForAccessibility: jest.fn() }));
jest.mock('../../src/services/metevo/secure-store', () => ({ hasDeviceLock: async () => false, authenticateToAccessSecrets: jest.fn() }));
jest.mock('../../src/services/metevo/nostr/invoiceService', () => ({
  INVOICE_REQUEST_TTL_MS: 100_000,
  isNostrTransport: () => true,
  createNostrInvoiceRelay: () => ({ requestInvoice: mockRequestInvoice, pollResponse: mockPoll, abandonRequest: jest.fn() }),
  getInvoiceService: () => ({ markPaying: mockMarkPaying, markFailed: mockMarkFailed, markPaidAndSendReceipt: mockReceipt }),
}));

import { usePaymentFlow } from '../../src/hooks/usePaymentFlow';
import type { OutgoingResume } from '../../src/services/metevo/nostr/resumeOutgoing';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let flow!: ReturnType<typeof usePaymentFlow>;
function Harness() { flow = usePaymentFlow(); return null; }

const PAYEE = '02' + 'b'.repeat(64);
const nowSec = () => Math.floor(Date.now() / 1000);

function target(overrides: Partial<OutgoingResume>): OutgoingResume {
  return {
    kind: 'review',
    requestId: 'req-1',
    recipient: 'Bob',
    recipientNodePubkey: PAYEE,
    amountUsd: 5,
    expiresAt: Date.now() + 80_000,
    invoice: 'lnbcrt1resumed',
    paymentHash: 'abcd',
    ...overrides,
  };
}

function decodedFor(overrides: Record<string, unknown> = {}) {
  return {
    paymentHash: 'abcd',
    payeePubkey: PAYEE,
    assetId: null,
    assetAmount: 500000000,
    amountMsat: 3000000,
    timestamp: nowSec(),
    expirySec: 3600,
    ...overrides,
  };
}

async function mountFlow(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(React.createElement(Harness)); });
  return tree;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDecode.mockResolvedValue(decodedFor());
});

test('answered record reopens in review after validation, without submitting', async () => {
  const tree = await mountFlow();
  await act(async () => { await flow.resume(target({ kind: 'review' })); });
  expect(mockDecode).toHaveBeenCalledWith('lnbcrt1resumed');
  expect(flow.stage).toBe('review');
  expect(flow.proposal).toMatchObject({ recipient: 'Bob', amount: 5, invoice: 'lnbcrt1resumed', requestId: 'req-1' });
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockMarkPaying).not.toHaveBeenCalled();
  expect(mockRequestInvoice).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});

test('a resumed invoice for another payee or amount never reaches review', async () => {
  const tree = await mountFlow();
  mockDecode.mockResolvedValue(decodedFor({ payeePubkey: '02' + 'c'.repeat(64) }));
  await act(async () => { await flow.resume(target({ kind: 'review' })); });
  expect(flow.stage).toBe('error');
  mockDecode.mockResolvedValue(decodedFor({ assetAmount: 100 }));
  await act(async () => { await flow.resume(target({ kind: 'review' })); });
  expect(flow.stage).toBe('error');
  expect(mockSubmit).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});

test('an invoice past its own expiry is refused', async () => {
  const tree = await mountFlow();
  mockDecode.mockResolvedValue(decodedFor({ timestamp: nowSec() - 4000, expirySec: 3600 }));
  await act(async () => { await flow.resume(target({ kind: 'review' })); });
  expect(flow.stage).toBe('error');
  expect(flow.proposal).toBeNull();
  await act(async () => { tree.unmount(); });
});

test('Confirm after a resume submits exactly once', async () => {
  const tree = await mountFlow();
  mockSubmit.mockResolvedValue({ paymentHash: 'abcd' });
  await act(async () => { await flow.resume(target({ kind: 'review' })); });
  await act(async () => { await flow.confirm(); });
  expect(mockMarkPaying).toHaveBeenCalledWith('req-1');
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  await act(async () => { tree.unmount(); });
});

test('requested record keeps polling the same request id', async () => {
  const tree = await mountFlow();
  mockPoll
    .mockResolvedValueOnce({ status: 'pending' })
    .mockResolvedValueOnce({ status: 'delivered', invoice: 'lnbcrt1late', paymentHash: 'abcd' });
  await act(async () => { await flow.resume(target({ kind: 'waiting', invoice: null })); });
  expect(mockPoll).toHaveBeenCalledTimes(2);
  expect(mockPoll.mock.calls.every(([id]) => id === 'req-1')).toBe(true);
  expect(mockRequestInvoice).not.toHaveBeenCalled();
  expect(flow.stage).toBe('review');
  expect(flow.proposal?.invoice).toBe('lnbcrt1late');
  await act(async () => { tree.unmount(); });
});

test('paying record checks the node, never resubmits, and journals + receipts a settled payment', async () => {
  const tree = await mountFlow();
  mockCheck.mockResolvedValue('settled');
  await act(async () => { await flow.resume(target({ kind: 'check-status', paymentHash: null })); });
  expect(mockCheck).toHaveBeenCalledWith('abcd');
  expect(flow.stage).toBe('settled');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockJournal).toHaveBeenCalledTimes(1);
  expect(mockReceipt).toHaveBeenCalledWith('req-1', 'abcd');
  await act(async () => { tree.unmount(); });
});

test('paying record whose payment failed ends failed and marks the request failed', async () => {
  const tree = await mountFlow();
  mockCheck.mockResolvedValue('failed');
  await act(async () => { await flow.resume(target({ kind: 'check-status' })); });
  expect(flow.stage).toBe('failed');
  expect(mockMarkFailed).toHaveBeenCalledWith('req-1');
  expect(mockSubmit).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});

test('paying record with an unreachable node stays unknown', async () => {
  const tree = await mountFlow();
  mockCheck.mockRejectedValue(new Error('offline'));
  await act(async () => { await flow.resume(target({ kind: 'check-status' })); });
  expect(flow.stage).toBe('unknown');
  expect(flow.canCheckStatus).toBe(true);
  expect(mockSubmit).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});
