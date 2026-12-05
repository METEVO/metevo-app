import { PurchaseOrder, UsdmPurchaseLedger } from '../../src/services/swap/usdmPurchase';
import type { WalletSession } from '../../src/hooks/useWalletSession';

let mockRows: PurchaseOrder[] = [];
let mockLedger: UsdmPurchaseLedger;
const mockClaim = jest.fn(async () => ({
  paymentHash: 'a'.repeat(64), assetId: 'rgb:usdm', assetAmount: 100000000, status: 'delivered',
}));
jest.mock('../../src/config/env', () => ({
  ENV: {
    EXPO_PUBLIC_WALLET_MODE: 'remote',
    EXPO_PUBLIC_NETWORK_TARGET: 'regtest',
    EXPO_PUBLIC_REAL_USDM_PURCHASE: false,
  },
}));
jest.mock('../../src/services/swap/purchaseStore', () => ({ purchaseLedgerFor: () => mockLedger }));
const mockRecordSettledPayment = jest.fn(async (_entry: unknown) => undefined);
jest.mock('../../src/services/metevo/paymentJournal', () => ({
  recordSettledPayment: (entry: unknown) => mockRecordSettledPayment(entry),
}));
jest.mock('../../src/services/metevo/relayClient', () => ({ loadRelayClient: async () => ({ claim: mockClaim }) }));
import { purchaseRuntime, resumePurchaseOrders } from '../../src/services/swap/purchaseRuntime';
import { PRE_SUBMIT_REJECTION_NAMES } from '../../src/services/metevo/rlnRestClient';

const quote = {
  paymentHash: 'a'.repeat(64), invoice: 'lnbcrt1test', sats: 1000, usdAmount: 1,
  assetId: 'rgb:usdm', assetAmount: 100000000, satsPerUsd: 1000, expiresAt: 100000,
};
const transfer = {
  transferId: '1', recipientId: 'receiver', kind: 'ReceiveWitness',
  status: 'Settled', amount: 100000000,
};

beforeEach(() => {
  mockRows = [{
    quote, rgbInvoice: 'rgb:invoice', recipientId: 'receiver',
    stage: 'paid', approvedAt: 1, updatedAt: 1,
  }];
  mockLedger = new UsdmPurchaseLedger({
    load: async () => mockRows,
    save: async (rows) => { mockRows = rows; },
  });
  mockClaim.mockClear();
  mockRecordSettledPayment.mockClear();
});

function setup() {
  const submitPayment = jest.fn();
  const refreshTransfers = jest.fn(async () => [transfer]);
  let session = {
    wallet: { nodePubkey: 'node', usdmAssetId: 'rgb:usdm' },
    connection: 'online', refreshTransfers, submitPayment,
  } as unknown as WalletSession;
  return {
    runtime: purchaseRuntime(() => session, 'node'), submitPayment, refreshTransfers,
    replaceSession(patch: Partial<WalletSession>) { session = { ...session, ...patch }; },
  };
}

test('startup recovery works with new purchases disabled and never submits prepared orders', async () => {
  const prepared: PurchaseOrder = {
    quote: { ...quote, paymentHash: 'b'.repeat(64) }, rgbInvoice: 'rgb:other',
    recipientId: 'other', stage: 'prepared', approvedAt: 1, updatedAt: 1,
  };
  mockRows.push(prepared);
  const { runtime, submitPayment } = setup();
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('delivered');
  expect(await runtime.ledger.get(prepared.quote.paymentHash)).toEqual(prepared);
  expect(submitPayment).not.toHaveBeenCalled();
  expect(mockClaim).toHaveBeenCalledTimes(1);
  expect(mockClaim).toHaveBeenCalledWith({ paymentHash: quote.paymentHash, rgbInvoice: 'rgb:invoice' });
});

test.each([
  { recipientId: 'unrelated' }, { status: 'WaitingCounterparty' },
  { amount: 1 }, { kind: 'Send' },
])('recovery waits for the exact settled local receive transfer: %j', async (patch) => {
  const { runtime, refreshTransfers, submitPayment } = setup();
  refreshTransfers.mockResolvedValue([{ ...transfer, ...patch }]);
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('receiving');
  refreshTransfers.mockResolvedValue([transfer]);
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('delivered');
  expect(mockClaim).toHaveBeenCalledTimes(1);
  expect(submitPayment).not.toHaveBeenCalled();
});

test('a different local asset cannot mark the purchase as delivered', async () => {
  const { runtime, replaceSession } = setup();
  replaceSession({ wallet: { nodePubkey: 'node', usdmAssetId: 'rgb:other' } as WalletSession['wallet'] });
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('receiving');
});

test.each([
  { wallet: { nodePubkey: 'different-wallet' } }, { connection: 'offline' },
])('a changed or disconnected wallet cannot submit a payment: %j', async (patch) => {
  const { runtime, replaceSession, submitPayment } = setup();
  replaceSession(patch as Partial<WalletSession>);
  await expect(runtime.ports.payInvoice(quote.invoice)).rejects.toThrow('not connected');
  expect(submitPayment).not.toHaveBeenCalled();
});

test.each([...PRE_SUBMIT_REJECTION_NAMES])(
  '%s rejection maps to PaymentValidationError so the order is not stuck paying',
  async (errorName) => {
    const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
    const { runtime, submitPayment } = setup();
    const rejection = new Error('rejected before submission');
    rejection.name = errorName;
    submitPayment.mockRejectedValueOnce(rejection);
    await expect(runtime.ports.payInvoice(quote.invoice)).rejects.toBeInstanceOf(PaymentValidationError);
  },
);

test('an RlnApiError from the node keeps the same classification', async () => {
  const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
  const { RlnApiError } = await import('../../src/services/metevo/rlnRestClient');
  const { runtime, submitPayment } = setup();
  submitPayment.mockRejectedValueOnce(new RlnApiError('/sendpayment', 403, 'LockedNode'));
  await expect(runtime.ports.payInvoice(quote.invoice)).rejects.toBeInstanceOf(PaymentValidationError);
});

test('a transport failure stays ambiguous instead of becoming a definitive rejection', async () => {
  const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
  const { runtime, submitPayment } = setup();
  const failure = new Error('timeout');
  failure.name = 'RlnUnreachableError';
  submitPayment.mockRejectedValueOnce(failure);
  await expect(runtime.ports.payInvoice(quote.invoice)).rejects.not.toBeInstanceOf(PaymentValidationError);
});

test('a transfer that existed before paying cannot mark the purchase as delivered', async () => {
  mockRows = [{ ...mockRows[0], stage: 'receiving', transfersBefore: [transfer.transferId] }];
  const { runtime, refreshTransfers } = setup();
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('receiving');
  refreshTransfers.mockResolvedValue([transfer, { ...transfer, transferId: '2' }]);
  await resumePurchaseOrders(runtime);
  expect((await runtime.ledger.get(quote.paymentHash))?.stage).toBe('delivered');
});

test('a delivered purchase lands in History and Spending', async () => {
  const { runtime } = setup();
  await resumePurchaseOrders(runtime);
  expect(mockRecordSettledPayment).toHaveBeenCalledTimes(1);
  expect(mockRecordSettledPayment).toHaveBeenCalledWith({
    direction: 'received', amountUsdm: 1, counterparty: 'USDm purchase', channel: 'remote', demo: false,
  });
});

test('the transfer baseline is read from the connected wallet', async () => {
  const { runtime, refreshTransfers } = setup();
  refreshTransfers.mockResolvedValue([transfer, { ...transfer, transferId: '9' }]);
  await expect(runtime.ports.listTransferIds()).resolves.toEqual(['1', '9']);
});
