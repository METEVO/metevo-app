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

test('formats asset amounts in announcements and biometric prompt and invokes onCompleted', async () => {
  const onCompleted = jest.fn();
  const p = ports({
    formatAsset: (raw) => `${(raw / 100).toFixed(2)} USDm`,
    onCompleted,
  });
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  expect(p.announce).toHaveBeenCalledWith('You pay 1000 sats and receive 1.00 USDm.');
  await flow.confirm();
  expect(p.authorize).toHaveBeenCalledWith('Swap 1000 sats for 1.00 USDm');
  expect(onCompleted).toHaveBeenCalledTimes(1);
});

test('fails closed if persisting the swap before whitelist throws', async () => {
  const p = ports();
  let calls = 0;
  const store: KaleidoSwapStore = {
    load: async () => null,
    save: async () => {
      calls += 1;
      if (calls >= 2) throw new Error('disk full');
    },
  };
  const flow = new KaleidoSwapFlow(p, store);
  flow.setAmount('1000');
  await flow.review();
  await flow.confirm();
  expect(p.whitelist).not.toHaveBeenCalled();
  expect(p.execute).not.toHaveBeenCalled();
  expect(flow.getState().stage).toBe('failed');
});

test('fails closed on a corrupt store and allows abandoning to recover', async () => {
  const p = ports();
  let saved: unknown = null;
  let corrupt = true;
  const store: KaleidoSwapStore = {
    load: async () => {
      if (corrupt) throw new Error('saved swap record is corrupt');
      return saved as never;
    },
    save: async (record) => {
      corrupt = false;
      saved = record;
    },
  };
  const flow = new KaleidoSwapFlow(p, store);
  await flow.restore();
  expect(flow.getState().stage).toBe('pending');
  expect(flow.getState().canAbandon).toBe(true);
  await flow.abandon();
  expect(flow.getState().stage).toBe('failed');
  expect(flow.getState().canAbandon).toBe(false);
  expect((saved as { stage: string }).stage).toBe('entry');
});

test('restores an executing swap, settles it, and abandons a stuck pending swap cleanly', async () => {
  const store = makeStore();
  await store.save({
    version: 1,
    stage: 'executing',
    quote: quote(),
    init: { swapstring: `1000000/btc/100/${ASSET}/1/${HASH}`, paymentHash: HASH },
    note: 'Authorizing…',
    updatedAt: Date.now(),
  });
  const onCompleted = jest.fn();
  const p = ports({ status: jest.fn(async () => 'succeeded'), onCompleted });
  const flow = new KaleidoSwapFlow(p, store);
  await flow.restore();
  expect(flow.getState().stage).toBe('completed');
  expect(onCompleted).toHaveBeenCalledTimes(1);

  // Ambiguous execute error moves to pending with abandon allowed.
  const store2 = makeStore();
  const p2 = ports({ execute: async () => { throw new Error('timeout'); } });
  const flow2 = new KaleidoSwapFlow(p2, store2);
  flow2.setAmount('1000');
  await flow2.review();
  await flow2.confirm();
  expect(flow2.getState().stage).toBe('pending');
  expect(flow2.getState().canAbandon).toBe(true);
  await flow2.abandon();
  expect(flow2.getState().stage).toBe('failed');
  expect((await store2.load())?.stage).toBe('entry');
});

test('drops an expired or wrong-asset review quote on restore and clears pre-init crashes', async () => {
  const store = makeStore();
  await store.save({
    version: 1,
    stage: 'review',
    quote: quote({ expiresAt: Date.now() - 10 }),
    init: null,
    note: null,
    updatedAt: Date.now(),
  });
  const flow = new KaleidoSwapFlow(ports(), store);
  await flow.restore();
  expect(flow.getState().stage).toBe('entry');

  await store.save({
    version: 1,
    stage: 'review',
    quote: quote({ assetId: 'rgb:other' }),
    init: null,
    note: null,
    updatedAt: Date.now(),
  });
  const flowWrongAsset = new KaleidoSwapFlow(ports({ expectedAssetId: () => ASSET }), store);
  await flowWrongAsset.restore();
  expect(flowWrongAsset.getState().stage).toBe('entry');

  await store.save({
    version: 1,
    stage: 'executing',
    quote: quote(),
    init: null,
    note: null,
    updatedAt: Date.now(),
  });
  const flowPreInit = new KaleidoSwapFlow(ports(), store);
  await flowPreInit.restore();
  expect(flowPreInit.getState().stage).toBe('failed');
});

test('concurrent double confirm during authorization submits once', async () => {
  let resolveAuth!: () => void;
  const authPromise = new Promise<void>((resolve) => { resolveAuth = resolve; });
  const p = ports({ authorize: jest.fn(() => authPromise) });
  const flow = new KaleidoSwapFlow(p, makeStore());
  flow.setAmount('1000');
  await flow.review();
  const first = flow.confirm();
  const second = flow.confirm();
  resolveAuth();
  await Promise.all([first, second]);
  expect(p.authorize).toHaveBeenCalledTimes(1);
  expect(p.init).toHaveBeenCalledTimes(1);
  expect(p.execute).toHaveBeenCalledTimes(1);
});
