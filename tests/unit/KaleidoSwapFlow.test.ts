import { KaleidoSwapFlow, type KaleidoSwapPorts } from '../../src/services/swap/kaleidoSwap';
import type { KaleidoQuote } from '../../src/services/swap/kaleidoMaker';
import type { KaleidoSwapStore } from '../../src/services/swap/kaleidoSwapStore';

const ASSET = 'rgb:asset';
const HASH = 'a'.repeat(64);

function quote(overrides: Partial<KaleidoQuote> = {}): KaleidoQuote {
  return {
    rfqId: 'rfq',
    assetId: ASSET,
    sats: 1_000,
    paySats: 1_000,
    assetAmount: 100,
    feeAssetAmount: 0,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

function makeStore(): KaleidoSwapStore {
  let saved: unknown = null;
  return {
    load: async () => saved as never,
    save: async (record) => { saved = record; },
  };
}

function ports(overrides: Partial<KaleidoSwapPorts> = {}) {
  const p: KaleidoSwapPorts = {
    quote: jest.fn(async () => quote()),
    init: jest.fn(async () => ({ swapstring: `1000000/btc/100/${ASSET}/1/${HASH}`, paymentHash: HASH })),
    whitelist: jest.fn(async () => undefined),
    execute: jest.fn(async () => undefined),
    status: jest.fn(async () => 'succeeded'),
    authorize: jest.fn(async () => undefined),
    announce: jest.fn(),
    now: () => Date.now(),
    sleep: async () => undefined,
    ...overrides,
  };
  return p;
}

test('quotes, confirms, whitelists and completes a swap once', async () => {
  const p = ports();
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  expect(flow.getState().stage).toBe('review');
  await flow.confirm();
  expect(p.init).toHaveBeenCalledTimes(1);
  expect(p.whitelist).toHaveBeenCalledTimes(1);
  expect(p.execute).toHaveBeenCalledTimes(1);
  expect(flow.getState().stage).toBe('completed');
});

test('a double confirm does not submit twice', async () => {
  const p = ports();
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  await flow.confirm();
  await flow.confirm();
  expect(p.init).toHaveBeenCalledTimes(1);
  expect(p.execute).toHaveBeenCalledTimes(1);
});

test('an expired quote is never submitted', async () => {
  const p = ports({ quote: async () => quote({ expiresAt: Date.now() - 1 }) });
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  await flow.confirm();
  expect(p.authorize).not.toHaveBeenCalled();
  expect(p.init).not.toHaveBeenCalled();
  expect(flow.getState().stage).toBe('failed');
});

test('a maker that returns a wrong swapstring fails before execute', async () => {
  const p = ports({
    init: async () => ({ swapstring: 'bad', paymentHash: HASH }),
  });
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  await flow.confirm();
  expect(p.whitelist).not.toHaveBeenCalled();
  expect(p.execute).not.toHaveBeenCalled();
  expect(flow.getState().stage).toBe('failed');
});

test('a node that refuses the swapstring does not execute', async () => {
  const p = ports({
    whitelist: async () => { throw new Error('not authorized'); },
  });
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  await flow.confirm();
  expect(p.execute).not.toHaveBeenCalled();
  expect(flow.getState().stage).toBe('failed');
});
