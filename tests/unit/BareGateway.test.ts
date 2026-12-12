jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/tmp/metevo-test/',
  readAsStringAsync: jest.fn(async () => mockDeviceConfigContent),
}));
jest.mock('../../src/services/metevo/secure-store', () => ({
  SecureWalletStoreError: class SecureWalletStoreError extends Error {},
  requireOwnerPresence: jest.fn().mockResolvedValue(undefined),
  createWalletEntry: jest.fn(async (name: string) => ({
    id: 'w-test',
    name,
    createdAt: new Date().toISOString(),
  })),
  readWalletMnemonicById: jest.fn().mockResolvedValue('fake test seed, never a real one'),
  listWallets: jest.fn(async () => [
    { id: 'w-test', name: 'Everyday wallet', createdAt: new Date().toISOString() },
  ]),
  walletExistsOnDevice: jest.fn().mockResolvedValue(false),
}));

/** Obviously fake device config; values are test-only, never real. */
const DEVICE_CONFIG_FIXTURE = {
  lspApiUrl: 'http://127.0.0.1:8080',
  lspBearerToken: 'test-token',
  lspPeerUri: `02${'d'.repeat(64)}@127.0.0.1:9735`,
  bitcoindRpcHost: '127.0.0.1',
  bitcoindRpcPort: 18443,
  bitcoindRpcUsername: 'regtest',
  bitcoindRpcPassword: 'test-only-password',
  rgbIndexerUrl: '127.0.0.1:50001',
  rgbProxyEndpoint: 'rpc://127.0.0.1:3000/json-rpc',
  nativeLibraryDir: '/data/app/~~test/app.metevo.wallet-test/lib/arm64',
};

let mockDeviceConfigContent = JSON.stringify(DEVICE_CONFIG_FIXTURE);

/**
 * A minimal but structurally valid bare bundle with one linked: addon
 * reference, so the gateway's addon rewrite runs for real in these tests.
 */
function miniWorkletBundle(): string {
  const header = {
    version: 0,
    id: null,
    main: '/main.js',
    imports: {},
    resolutions: {
      '/main.js': {
        '#package': '/package.json',
        'bare-type': { addon: 'linked:libbare-type.1.4.0.so' },
      },
    },
    addons: ['linked:libbare-type.1.4.0.so'],
    assets: [],
    files: {
      '/package.json': { offset: 0, length: 2, mode: 420 },
      '/main.js': { offset: 2, length: 2, mode: 420 },
    },
  };
  const json = JSON.stringify(header);
  return String(json.length + 1) + '\n' + json + '{}';
}

jest.mock('../../bare/wallet.bundle.js', () => {
  const header = {
    version: 0,
    id: null,
    main: '/main.js',
    imports: {},
    resolutions: {
      '/main.js': {
        '#package': '/package.json',
        'bare-type': { addon: 'linked:libbare-type.1.4.0.so' },
      },
    },
    addons: ['linked:libbare-type.1.4.0.so'],
    assets: [],
    files: {
      '/package.json': { offset: 0, length: 2, mode: 420 },
      '/main.js': { offset: 2, length: 2, mode: 420 },
    },
  };
  const json = JSON.stringify(header);
  return String(json.length + 1) + '\n' + json + '{}';
}, { virtual: true });

import { createBareWalletSessionGateway } from '../../src/services/metevo/bareGateway';
import { Worklet } from 'react-native-bare-kit';

const mockedSecureStore = jest.mocked(
  require('../../src/services/metevo/secure-store'),
);

interface FakeWorklet {
  dataHandlers: Array<(chunk: Uint8Array) => void>;
  written: string[];
  started: { entry: string; source: string } | null;
}

function lastWorklet(): FakeWorklet {
  const instances = (
    Worklet as unknown as { mockInstances: FakeWorklet[] }
  ).mockInstances;
  const instance = instances.at(-1);
  if (instance === undefined) {
    throw new Error('no worklet was constructed');
  }
  return instance;
}

/** Simulates the worklet: feeds a frame back through the data handlers. */
function emitFromWorklet(worklet: FakeWorklet, frame: object): void {
  const chunk = new TextEncoder().encode(JSON.stringify(frame) + '\n');
  for (const handler of worklet.dataHandlers) {
    handler(chunk);
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const originalFetch = global.fetch;

beforeEach(() => {
  mockDeviceConfigContent = JSON.stringify(DEVICE_CONFIG_FIXTURE);
  mockedSecureStore.requireOwnerPresence.mockClear();
  mockedSecureStore.readWalletMnemonicById.mockClear();
  // Scoped stub: jest.restoreAllMocks would also strip the implementations
  // of the global setup-file mocks (Worklet, resolveAssetSource).
  (global as { fetch: unknown }).fetch = jest.fn(async () => ({
    text: async () => miniWorkletBundle(),
  }));
});

afterEach(() => {
  (global as { fetch: unknown }).fetch = originalFetch;
});

describe('bare gateway ipc bridge', () => {
  test('hands the reviewed payment to the worklet with the invoice', async () => {
    const gateway = createBareWalletSessionGateway();
    const expected = { payeePubkey: `02${'a'.repeat(64)}`, assetAmountBaseUnits: 100 };

    const paying = gateway.submitPayment({ invoice: 'lnbcrt1test', expected });
    await flushMicrotasks();

    const worklet = lastWorklet();
    for (const line of worklet.written) {
      const check = JSON.parse(line);
      emitFromWorklet(worklet, {
        id: check.id,
        ok: true,
        result:
          check.method === 'decodeInvoice'
            ? { payeePubkey: expected.payeePubkey, assetId: 'rgb:usdm', assetAmount: 100 }
            : { usdmAssetId: 'rgb:usdm', nodePubkey: null, btcSpendableSat: 0, balanceUsdmBaseUnits: 0, channelReady: true },
      });
    }
    await flushMicrotasks();

    const request = JSON.parse(worklet.written.at(-1)!);
    expect(request.method).toBe('submitPayment');
    expect(request.params).toEqual({ invoice: 'lnbcrt1test', expected });
    emitFromWorklet(worklet, { id: request.id, ok: true, result: { paymentHash: null } });
    await paying;
  });

  test('asks the worklet to take over only through takeOverWallet', async () => {
    const gateway = createBareWalletSessionGateway();

    const opening = gateway.takeOverWallet!('w-test', () => undefined);
    await flushMicrotasks();

    const worklet = lastWorklet();
    const request = JSON.parse(worklet.written.at(-1)!);
    expect(request.method).toBe('takeOverWallet');
    expect(request.params.mnemonic).toBe('fake test seed, never a real one');
    emitFromWorklet(worklet, { id: request.id, ok: true, result: { channelReady: true } });
    await opening;
  });

  test('sends the seed and wallet config, and reports progress events', async () => {
    const gateway = createBareWalletSessionGateway();
    const progressSteps: string[] = [];

    const opening = gateway.openWallet('w-test', (step) =>
      progressSteps.push(step),
    );
    await flushMicrotasks();

    const worklet = lastWorklet();
    // The gateway passes the pre-packed bundle straight to BareKit without
    // rewriting linked: addon specifiers (bare-module@7.0.3 resolves them natively).
    expect(worklet.started?.entry).toBe('/wallet.bundle');
    expect(worklet.started?.source).toContain('"addon":"linked:libbare-type.1.4.0.so"');
    expect(worklet.written).toHaveLength(1);
    const request = JSON.parse(worklet.written[0]);
    expect(request.method).toBe('openWallet');
    expect(request.params.mnemonic).toBe('fake test seed, never a real one');
    expect(request.params.walletConfig.lspBaseUrl).toBe('http://127.0.0.1:8080');
    expect(request.params.lspPeerUri).toBe(DEVICE_CONFIG_FIXTURE.lspPeerUri);

    emitFromWorklet(worklet, {
      event: 'progress',
      step: 'connecting-lsp',
      message: 'Connecting to the METEVO LSP…',
    });
    emitFromWorklet(worklet, {
      id: request.id,
      ok: true,
      result: { channelReady: true },
    });
    await opening;

    expect(progressSteps).toContain('connecting-lsp');
    expect(
      mockedSecureStore.requireOwnerPresence.mock.invocationCallOrder[0],
    ).toBeDefined();
  });

  test('correlates replies to the right request and reports worklet errors', async () => {
    const gateway = createBareWalletSessionGateway();

    const statusPromise = gateway.readStatus();
    await flushMicrotasks();

    const worklet = lastWorklet();
    const request = JSON.parse(worklet.written.at(-1)!);
    emitFromWorklet(worklet, {
      id: request.id,
      ok: true,
      result: {
        nodePubkey: 'test-node-pubkey',
        btcSpendableSat: 0,
        balanceUsdmBaseUnits: 2_000_000_000,
        channelReady: true,
      },
    });

    await expect(statusPromise).resolves.toMatchObject({
      nodePubkey: 'test-node-pubkey',
      channelReady: true,
    });

    const failing = gateway.submitPayment({ invoice: 'rgb:demo' });
    await flushMicrotasks();
    const failureRequest = JSON.parse(worklet.written.at(-1)!);
    emitFromWorklet(worklet, {
      id: failureRequest.id,
      ok: false,
      error: 'the proposal is not a payable lightning invoice; nothing was submitted',
    });

    await expect(failing).rejects.toThrow('nothing was submitted');
  });

  test('keeps partial frames across chunks until the newline arrives', async () => {
    const gateway = createBareWalletSessionGateway();
    const statusPromise = gateway.readStatus();
    await flushMicrotasks();

    const worklet = lastWorklet();
    const request = JSON.parse(worklet.written.at(-1)!);
    const reply = JSON.stringify({
      id: request.id,
      ok: true,
      result: { nodePubkey: 'pk', btcSpendableSat: 0, balanceUsdmBaseUnits: null, channelReady: false },
    });
    const chunk = new TextEncoder().encode(reply + '\n');
    // Split one reply across two data events to simulate stream chunks.
    const firstHandler = worklet.dataHandlers[0];
    firstHandler(chunk.slice(0, 10));
    firstHandler(chunk.slice(10));

    await expect(statusPromise).resolves.toMatchObject({ nodePubkey: 'pk' });
  });
});

 test('RGB receive crosses IPC with asset and amount and preserves recipient identity', async () => {
   const gateway = createBareWalletSessionGateway();
   const receiving = gateway.createRgbReceiveInvoice('rgb:asset', 100000000);
   await flushMicrotasks();
   const worklet = lastWorklet();
   const request = JSON.parse(worklet.written[worklet.written.length - 1]);
   expect(request).toMatchObject({ method: 'createRgbReceiveInvoice', params: { assetId: 'rgb:asset', amountBaseUnits: 100000000 } });
   emitFromWorklet(worklet, { id: request.id, ok: true, result: { invoice: 'rgb:invoice', recipientId: 'utxob:recipient' } });
   await expect(receiving).resolves.toEqual({ invoice: 'rgb:invoice', recipientId: 'utxob:recipient' });
 });

 test('refuses a relay invoice that does not match the reviewed payment', async () => {
   const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
   const gateway = createBareWalletSessionGateway();
   const submitted = gateway.submitPayment({
     invoice: 'lnbcrt1reviewed',
     expected: { payeePubkey: `02${'ab'.repeat(32)}`, assetAmountBaseUnits: 500_000_000 },
   });
   await flushMicrotasks();
   const worklet = lastWorklet();
   const requests = worklet.written.map((line) => JSON.parse(line));
   expect(requests.map((request) => request.method).sort()).toEqual(['decodeInvoice', 'readStatus']);
   for (const request of requests) {
     emitFromWorklet(worklet, {
       id: request.id,
       ok: true,
       result:
         request.method === 'decodeInvoice'
           ? {
               payeePubkey: `02${'ab'.repeat(32)}`,
               assetId: 'rgb:usdm',
               assetAmount: 900_000_000,
             }
           : { usdmAssetId: 'rgb:usdm', nodePubkey: null, btcSpendableSat: 0, balanceUsdmBaseUnits: 0, channelReady: true },
     });
   }
   await expect(submitted).rejects.toBeInstanceOf(PaymentValidationError);
 });

 test('refuses a reviewed payment when the wallet USDm asset is unknown', async () => {
   const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
   const gateway = createBareWalletSessionGateway();
   const submitted = gateway.submitPayment({
     invoice: 'lnbcrt1reviewed',
     expected: { payeePubkey: `02${'ab'.repeat(32)}`, assetAmountBaseUnits: 500_000_000 },
   });
   await flushMicrotasks();
   const worklet = lastWorklet();
   for (const request of worklet.written.map((line) => JSON.parse(line))) {
     emitFromWorklet(worklet, {
       id: request.id,
       ok: true,
       result:
         request.method === 'decodeInvoice'
           ? { payeePubkey: `02${'ab'.repeat(32)}`, assetId: 'rgb:usdm', assetAmount: 500_000_000 }
           : { usdmAssetId: null, nodePubkey: null, btcSpendableSat: 0, balanceUsdmBaseUnits: null, channelReady: true },
     });
   }
   await expect(submitted).rejects.toBeInstanceOf(PaymentValidationError);
 });

 test('preserves PaymentValidationError and node rejection errorName across IPC', async () => {
   const { PaymentValidationError } = await import('../../src/services/metevo/paymentGuard');
   const gateway = createBareWalletSessionGateway();

   const invalid = gateway.createRgbReceiveInvoice('rgb:wrong', 100000000);
   await flushMicrotasks();
   const worklet = lastWorklet();
   const invalidReq = JSON.parse(worklet.written[worklet.written.length - 1]);
   emitFromWorklet(worklet, {
     id: invalidReq.id,
     ok: false,
     error: 'unexpected receive asset',
     errorName: 'PaymentValidationError',
   });
   await expect(invalid).rejects.toBeInstanceOf(PaymentValidationError);

   const insufficient = gateway.submitPayment({ invoice: 'lnbcrt1test' });
   await flushMicrotasks();
   const insufficientReq = JSON.parse(worklet.written[worklet.written.length - 1]);
   emitFromWorklet(worklet, {
     id: insufficientReq.id,
     ok: false,
     error: 'insufficient funds',
     errorName: 'InsufficientFunds',
   });
    await expect(insufficient).rejects.toMatchObject({
      name: 'InsufficientFunds',
      message: 'insufficient funds',
    });

    // The worklet emits errorName: 'Error' alongside classified errorCode values
    // (WalletVssFenceError, WalletVssUnreachableError, WalletStateCorruptedError).
    // The gateway must preserve errorCode instead of letting generic 'Error' win.
    for (const errorCode of [
      'WalletVssFenceError',
      'WalletVssUnreachableError',
      'WalletStateCorruptedError',
    ]) {
      const opening = gateway.openWallet('w-test', () => undefined);
      await flushMicrotasks();
      const openReq = JSON.parse(worklet.written[worklet.written.length - 1]);
      emitFromWorklet(worklet, {
        id: openReq.id,
        ok: false,
        error: `simulated ${errorCode}`,
        errorName: 'Error',
        errorCode,
      });
      await expect(opening).rejects.toMatchObject({
        name: errorCode,
        message: `simulated ${errorCode}`,
      });
    }
  });
