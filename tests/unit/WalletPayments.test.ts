jest.mock('@utexo/wdk-rgb-lightning', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/tmp/metevo-test/',
  cacheDirectory: '/tmp/metevo-cache/',
  readAsStringAsync: jest.fn(async () => mockDeviceConfigContent),
}));

/** Obviously fake device config; values are test-only, never real. */
const DEVICE_CONFIG_FIXTURE = {
  lspApiUrl: 'http://127.0.0.1:8080',
  lspBearerToken: 'test-token',
  lspPeerUri: `02${'b'.repeat(64)}@127.0.0.1:9735`,
  bitcoindRpcHost: '127.0.0.1',
  bitcoindRpcPort: 18443,
  bitcoindRpcUsername: 'regtest',
  bitcoindRpcPassword: 'test-only-password',
  rgbIndexerUrl: 'http://127.0.0.1:3000',
  rgbProxyEndpoint: 'rpc://127.0.0.1:3000/json-rpc',
  nativeLibraryDir: '/data/app/~~test/app.metevo.wallet-test/lib/arm64',
};

let mockDeviceConfigContent = JSON.stringify(DEVICE_CONFIG_FIXTURE);
jest.mock('../../src/services/metevo/secure-store', () => ({
  SecureWalletStoreError: class SecureWalletStoreError extends Error {},
  authenticateToAccessSecrets: jest.fn().mockResolvedValue(undefined),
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
  deviceSupportsBiometrics: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../src/services/metevo/wallet', () => ({
  ...jest.requireActual('../../src/services/metevo/wallet'),
  createMetevoWallet: jest.fn(),
  findAssetIdByTicker: jest.fn().mockResolvedValue(null),
  getMetevoWalletStatus: jest.fn().mockResolvedValue({
    pubkey: 'test-node-pubkey',
    btcSpendableSat: 0,
    usdmBaseUnits: null,
    usdmChannelReady: false,
    unlocked: true,
  }),
  shutdownMetevoWallet: jest.fn().mockResolvedValue(undefined),
}));

const mockedWalletService = jest.mocked(
  require('../../src/services/metevo/wallet'),
);

type GatewayModule = {
  createWalletSessionGateway: () => import('../../src/services/metevo/wallet-gateway').WalletSessionGateway;
};

const PAYMENT_HASH = 'a24672c1b3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0';

function makeAccount(paymentStatus: string) {
  return {
    unlock: jest.fn().mockResolvedValue(undefined),
    sync: jest.fn().mockResolvedValue(undefined),
    listPayments: jest.fn().mockResolvedValue({
      payments: [{ payment_hash: PAYMENT_HASH, status: paymentStatus }],
    }),
    sendPayment: jest.fn().mockResolvedValue({ payment_hash: PAYMENT_HASH }),
  };
}

/**
 * Loads the gateway inside a fresh module registry with the requested
 * wallet mode: config/env parses and caches the environment at import
 * time, so the mode must be set before the (re-)import. The in-process
 * wdk gateway lives outside the app bundle, in wdkNodeGateway.
 */
function loadGateway(mode: 'mock' | 'wdk'): GatewayModule {
  let loaded!: GatewayModule;
  jest.isolateModules(() => {
    process.env.EXPO_PUBLIC_WALLET_MODE = mode;
    process.env.EXPO_PUBLIC_CHANNEL_PROVISION_TIMEOUT_MS = '5000';
    const gatewayModule =
      mode === 'wdk'
        ? require('../../src/services/metevo/wdkNodeGateway')
        : require('../../src/services/metevo/wallet-gateway');
    loaded = {
      createWalletSessionGateway: () =>
        mode === 'wdk'
          ? gatewayModule.createWdkWalletSessionGateway()
          : gatewayModule.createWalletSessionGateway(),
    };
  });
  return loaded;
}

async function openGatewayWithAccount(account: Record<string, jest.Mock>) {
  mockedWalletService.createMetevoWallet.mockResolvedValue({
    manager: {} as never,
    account: account as never,
  });
  const { createWalletSessionGateway } = loadGateway('wdk');
  const gateway = createWalletSessionGateway();
  const opening = gateway.openWallet('w-test', () => undefined);
  await jest.advanceTimersByTimeAsync(60_000);
  await opening;
  return gateway;
}

describe('payment status mapping', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test.each([
    ['Succeeded', 'settled'],
    ['Failed', 'failed'],
    ['Pending', 'pending'],
  ])('maps node status %s to %s', async (nodeStatus, expected) => {
    const gateway = await openGatewayWithAccount(makeAccount(nodeStatus));

    const submitted = await gateway.submitPayment({
      invoice: 'lnbcrt1000u1pmockfakeppayload-not-a-real-invoice',
    });
    expect(submitted.paymentHash).toBe(PAYMENT_HASH);
    await expect(gateway.checkPayment(PAYMENT_HASH)).resolves.toBe(expected);
  });

  test('reports unknown when the node has no matching payment', async () => {
    const account = makeAccount('Succeeded');
    account.listPayments.mockResolvedValue({ payments: [] });
    const gateway = await openGatewayWithAccount(account);

    await gateway.submitPayment({ invoice: 'lnbcrt1000u1pmockfakeppayload-not-a-real-invoice' });
    await expect(gateway.checkPayment(PAYMENT_HASH)).resolves.toBe('unknown');
  });

  test('reports unknown when the hash is untrackable', async () => {
    const gateway = await openGatewayWithAccount(makeAccount('Succeeded'));
    await expect(gateway.checkPayment('')).resolves.toBe('unknown');
  });
});

describe('mock payment sequence', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('stays pending first, then settles, never guessing', async () => {
    const { createWalletSessionGateway } = loadGateway('mock');
    const gateway = createWalletSessionGateway();
    const creating = gateway.createWallet('Everyday wallet');
    await jest.advanceTimersByTimeAsync(5_000);
    await creating;

    const submitting = gateway.submitPayment({ invoice: 'rgb:demo' });
    await jest.advanceTimersByTimeAsync(5_000);
    const submitted = await submitting;
    expect(submitted.paymentHash).not.toBeNull();

    await expect(gateway.checkPayment(submitted.paymentHash as string)).resolves.toBe('pending');
    await expect(gateway.checkPayment(submitted.paymentHash as string)).resolves.toBe('settled');
  });
});

describe('createUsdmLightningInvoice', () => {
  test('reads rgb_htlc_min_msat from getNodeInfo and passes amountMsat for RGB invoices', async () => {
    const { createUsdmLightningInvoice } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ rgb_htlc_min_msat: 3_000_000 }),
      createLightningInvoice: jest.fn().mockResolvedValue({
        invoice: 'lnbcrt30u1ptestinvoice',
        payment_hash: PAYMENT_HASH,
      }),
    };

    const result = await createUsdmLightningInvoice(account as never, 'rgb:usdm-asset', 200_000_000);
    expect(account.getNodeInfo).toHaveBeenCalledTimes(1);
    expect(account.createLightningInvoice).toHaveBeenCalledWith({
      amountMsat: 3_000_000,
      expirySec: 3600,
      assetId: 'rgb:usdm-asset',
      assetAmount: 200_000_000,
    });
    expect(result).toEqual({
      invoice: 'lnbcrt30u1ptestinvoice',
      paymentHash: PAYMENT_HASH,
    });
  });

  test('falls back to 3_000_000 msat when rgb_htlc_min_msat is missing or below 1000', async () => {
    const { createUsdmLightningInvoice } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ rgb_htlc_min_msat: 0 }),
      createLightningInvoice: jest.fn().mockResolvedValue({ invoice: 'lnbcrt30u1pfallback' }),
    };

    await createUsdmLightningInvoice(account as never, 'rgb:usdm-asset', 100_000_000);
    expect(account.createLightningInvoice).toHaveBeenCalledWith({
      amountMsat: 3_000_000,
      expirySec: 3600,
      assetId: 'rgb:usdm-asset',
      assetAmount: 100_000_000,
    });
  });

  test('decodes paymentHash via decodeInvoice when createLightningInvoice omits payment_hash', async () => {
    const { createUsdmLightningInvoice } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ rgb_htlc_min_msat: 3_000_000 }),
      createLightningInvoice: jest.fn().mockResolvedValue({ invoice: 'lnbcrt30u1ponlyinvoice' }),
      decodeInvoice: jest.fn().mockResolvedValue({ payment_hash: PAYMENT_HASH }),
    };

    const result = await createUsdmLightningInvoice(account as never, 'rgb:usdm-asset', 100_000_000);
    expect(account.decodeInvoice).toHaveBeenCalledWith('lnbcrt30u1ponlyinvoice');
    expect(result).toEqual({
      invoice: 'lnbcrt30u1ponlyinvoice',
      paymentHash: PAYMENT_HASH,
    });
  });

  test('rejects a receive invoice when no RGB asset is known', async () => {
    const { createUsdmLightningInvoice } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn(),
      createLightningInvoice: jest.fn(),
    };

    await expect(createUsdmLightningInvoice(account as never, null, null)).rejects.toThrow(
      'the USDm asset is not known to this wallet',
    );
    expect(account.createLightningInvoice).not.toHaveBeenCalled();
  });
});

describe('whitelistSwapOnAccount', () => {
  test('falls back to the native binding _node.taker when account.taker is absent', async () => {
    const { whitelistSwapOnAccount } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const taker = jest.fn();
    await whitelistSwapOnAccount({ _node: { taker } } as never, '1000/btc/100/rgb:asset/1/hash');
    expect(taker).toHaveBeenCalledWith({ swapstring: '1000/btc/100/rgb:asset/1/hash' });
  });

  test('calls account.taker directly when exposed on the account facade', async () => {
    const { whitelistSwapOnAccount } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const taker = jest.fn().mockResolvedValue(undefined);
    await whitelistSwapOnAccount({ taker } as never, '1000/btc/100/rgb:asset/1/hash');
    expect(taker).toHaveBeenCalledWith({ swapstring: '1000/btc/100/rgb:asset/1/hash' });
  });

  test('throws PaymentValidationError when neither account nor native binding exposes taker', async () => {
    const { whitelistSwapOnAccount, PaymentValidationError } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    await expect(whitelistSwapOnAccount({} as never, '1000/btc/100/rgb:asset/1/hash')).rejects.toThrow(
      PaymentValidationError,
    );
  });
});

describe('getMetevoWalletStatus btcSpendableSat', () => {
  test('adds usable BTC-only channel outbound sats to on-chain vanilla spendable', async () => {
    const { getMetevoWalletStatus } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ pubkey: 'node-pk' }),
      getBalanceDetails: jest.fn().mockResolvedValue({ vanilla: { spendable: 5_000 } }),
      getTokenBalance: jest.fn().mockResolvedValue(0),
      listChannels: jest.fn().mockResolvedValue({
        channels: [
          // Usable BTC-only channel (94,000.999 sats -> 94,000 sats)
          {
            channel_id: 'btc-usable',
            peer_pubkey: 'peer-1',
            asset_id: null,
            status: 'Opened',
            is_usable: true,
            outbound_balance_msat: 94_000_999,
          },
          // Ready BTC-only channel without is_usable field (6,000 sats)
          {
            channel_id: 'btc-ready-fallback',
            peer_pubkey: 'peer-2',
            ready: true,
            outbound_balance_msat: 6_000_500,
          },
        ],
      }),
    };

    const status = await getMetevoWalletStatus(account as never, null);
    expect(status.btcSpendableSat).toBe(105_000);
  });

  test('ignores RGB channel sats and Closing or unusable BTC channels', async () => {
    const { getMetevoWalletStatus } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ pubkey: 'node-pk' }),
      getBalanceDetails: jest.fn().mockResolvedValue({ vanilla: { spendable: 1_200 } }),
      getTokenBalance: jest.fn().mockResolvedValue(0),
      listChannels: jest.fn().mockResolvedValue({
        channels: [
          // Usable BTC channel: counted (50,000 sats)
          {
            channel_id: 'btc-ok',
            peer_pubkey: 'peer-1',
            asset_id: null,
            status: 'Opened',
            is_usable: true,
            outbound_balance_msat: 50_000_000,
          },
          // RGB asset channel: ignored even though usable
          {
            channel_id: 'rgb-ch',
            peer_pubkey: 'peer-2',
            asset_id: 'rgb:usdm-asset',
            asset_local_amount: 100_000_000,
            status: 'Opened',
            is_usable: true,
            outbound_balance_msat: 30_000_000,
          },
          // Closing BTC channel: ignored
          {
            channel_id: 'btc-closing',
            peer_pubkey: 'peer-3',
            asset_id: null,
            status: 'Closing',
            is_usable: true,
            outbound_balance_msat: 40_000_000,
          },
          // Unusable BTC channel (is_usable: false takes precedence over ready: true): ignored
          {
            channel_id: 'btc-unusable',
            peer_pubkey: 'peer-4',
            asset_id: null,
            status: 'Opened',
            is_usable: false,
            ready: true,
            outbound_balance_msat: 20_000_000,
          },
          // Not-ready BTC channel without is_usable: ignored
          {
            channel_id: 'btc-not-ready',
            peer_pubkey: 'peer-5',
            status: 'Opened',
            ready: false,
            outbound_balance_msat: 10_000_000,
          },
        ],
      }),
    };

    const status = await getMetevoWalletStatus(account as never, 'rgb:usdm-asset');
    expect(status.btcSpendableSat).toBe(51_200);
  });

  test('does not mark an Opening RGB channel as unreachable (usdmChannelOpen stays false)', async () => {
    const { getMetevoWalletStatus } = jest.requireActual(
      '../../src/services/metevo/wallet',
    ) as typeof import('../../src/services/metevo/wallet');
    const account = {
      getNodeInfo: jest.fn().mockResolvedValue({ pubkey: 'node-pk' }),
      getBalanceDetails: jest.fn().mockResolvedValue({ vanilla: { spendable: 0 } }),
      getTokenBalance: jest.fn().mockResolvedValue(0),
      listChannels: jest.fn().mockResolvedValue({
        channels: [
          {
            channel_id: 'rgb-opening',
            peer_pubkey: 'peer-1',
            asset_id: 'rgb:usdm-asset',
            asset_local_amount: 0,
            status: 'Opening',
            ready: false,
            is_usable: false,
          },
        ],
      }),
    };

    const status = await getMetevoWalletStatus(account as never, 'rgb:usdm-asset');
    expect(status.usdmChannelReady).toBe(false);
    expect(status.usdmChannelOpen).toBe(false);
  });
});
