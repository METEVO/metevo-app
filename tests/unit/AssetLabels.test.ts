jest.mock('expo-file-system/legacy', () => ({ documentDirectory: '/tmp/asset-labels-test/' }));
jest.mock('../../src/services/metevo/secure-store', () => ({
  authenticateToAccessSecrets: jest.fn(),
}));

import type { WalletInstruction } from '../../src/ai/qwen';
import type { JournalEntry } from '../../src/services/metevo/paymentJournal';
import type { RlnRestClient } from '../../src/services/metevo/rlnRestClient';

type Modules = {
  journal: typeof import('../../src/services/metevo/journalMessages');
  messages: typeof import('../../src/services/metevo/paymentMessages');
  mapping: typeof import('../../src/utils/voiceIntentMapping');
  replies: typeof import('../../src/voice/replies');
  intents: typeof import('../../src/voice/intents');
  balance: typeof import('../../src/utils/balanceFormat');
  remote: typeof import('../../src/services/metevo/remoteRlnGateway');
  asset: typeof import('../../src/config/asset');
};

/** Loads the modules against a Mutinynet build: test USDT, precision 6. */
function loadWithTestUsdt(assetId: string | null = 'rgb:usdt-test'): Modules {
  let modules!: Modules;
  jest.isolateModules(() => {
    const { ENV } = jest.requireActual('../../src/config/env');
    jest.doMock('../../src/config/env', () => ({
      ENV: {
        ...ENV,
        EXPO_PUBLIC_WALLET_NETWORK: 'signet',
        EXPO_PUBLIC_ASSET_TICKER: 'USDT',
        EXPO_PUBLIC_ASSET_ID: assetId ?? undefined,
        EXPO_PUBLIC_RLN_USDM_ASSET_ID: undefined,
        EXPO_PUBLIC_ASSET_PRECISION: 6,
      },
    }));
    modules = {
      journal: require('../../src/services/metevo/journalMessages'),
      messages: require('../../src/services/metevo/paymentMessages'),
      mapping: require('../../src/utils/voiceIntentMapping'),
      replies: require('../../src/voice/replies'),
      intents: require('../../src/voice/intents'),
      balance: require('../../src/utils/balanceFormat'),
      remote: require('../../src/services/metevo/remoteRlnGateway'),
      asset: require('../../src/config/asset'),
    };
  });
  return modules;
}

function instruction(overrides: Partial<WalletInstruction>): WalletInstruction {
  return {
    intent: 'SEND_PAYMENT',
    amount: null,
    currency: null,
    recipient: null,
    timeframe: null,
    limit: null,
    purpose: null,
    target_layer: null,
    ...overrides,
  };
}

const sentEntry: JournalEntry = {
  id: 'p1',
  direction: 'sent',
  amountUsdm: 5,
  counterparty: 'pippo',
  channel: 'remote',
  settledAt: new Date(2026, 11, 13, 10).toISOString(),
  demo: false,
} as JournalEntry;

describe('a Mutinynet build names test USDT, never USDm', () => {
  const modules = loadWithTestUsdt();

  test('the configured asset uses precision 6', () => {
    expect(modules.asset.ASSET).toMatchObject({ ticker: 'USDT', precision: 6, assetId: 'rgb:usdt-test' });
    expect(modules.asset.wholeToBaseUnits(20)).toBe(20_000_000);
    expect(modules.balance.formatUsdmBalance(20_000_000)).toBe('20.00 USDT (test)');
    expect(modules.balance.parseAmountBaseUnits('20.5')).toBe(20_500_000);
  });

  test('history and payment copy show USDT (test)', () => {
    expect(modules.journal.describeEntry(sentEntry)).toBe('Sent 5.00 USDT (test) to pippo');
    expect(modules.journal.spokenHistory([sentEntry], new Date(2026, 11, 13, 12))).toBe(
      'Your last payments: Sent 5 dollars to pippo, today.',
    );
    expect(modules.messages.paymentMessage('review', { recipient: 'Bob', amount: 20 }).title).toBe(
      'Send 20 USDT (test) to Bob?',
    );
    expect(modules.messages.lowBalanceWarning(20, 12_500_000)).toContain('12.50 USDT (test)');
  });

  test('voice announcements say USDT', () => {
    const send = modules.mapping.intentActionFromInstruction(
      instruction({ amount: 25, currency: 'USDT', recipient: 'Andrea' }),
      'Send 25 USDT to Andrea',
    )!;
    expect(send.cardId).toBe('send-usdm');
    expect(send.announcement).toBe('Preparing to send 25 USDT to Andrea. Review and confirm.');
    const swap = modules.mapping.intentActionFromInstruction(
      instruction({ intent: 'SWAP', amount: 10, currency: 'USDT' }),
      'Buy 10 USDT with sats',
    )!;
    expect(swap.payload).toEqual({ purchaseUsd: true, draft: '10' });
    expect(swap.announcement).toContain('Opening Buy USDT.');
    expect(modules.replies.replyForIntent('swap')).toContain('Buy USDT.');
    for (const spoken of [send.announcement, swap.announcement, modules.replies.replyForIntent('swap')]) {
      expect(spoken).not.toMatch(/USDm|\(test\)|Tether/);
    }
  });

  test('spoken USDm and dollars still parse, surfaced as USDT', () => {
    for (const transcript of ['send 5 usdm to Bob', 'send 5 dollars to Bob', 'send 5 usdt to Bob']) {
      expect(modules.intents.parseWithRules(transcript)).toMatchObject({ amount: 5, currency: 'USDT' });
    }
  });
});

describe('the remote gateway with test USDT', () => {
  const PEER = `03${'b'.repeat(64)}`;

  function fakeClient(assetId: string | null): jest.Mocked<RlnRestClient> {
    return {
      nodeInfo: jest.fn(async () => ({ pubkey: `02${'a'.repeat(64)}`, num_usable_channels: 1, rgb_htlc_min_msat: 3_000_000 })),
      findNiaAssetIdByTicker: jest.fn(async () => assetId),
      listChannels: jest.fn(async () => [
        { channel_id: 'c1', peer_pubkey: PEER, is_usable: true, asset_id: 'rgb:usdt-test', asset_local_amount: 1 },
      ]),
      createLnInvoice: jest.fn(async () => 'lnbcrt1invoice'),
      decodeLnInvoicePaymentHash: jest.fn(async () => 'f'.repeat(64)),
      decodeLnInvoice: jest.fn(async () => ({
        paymentHash: 'e'.repeat(64),
        payeePubkey: PEER,
        amountMsat: 3_000_000,
        assetId: 'rgb:usdt-test',
        assetAmount: 20_000_000,
      })),
      sendPayment: jest.fn(async () => ({ paymentHash: 'e'.repeat(64), status: 'Pending' })),
    } as unknown as jest.Mocked<RlnRestClient>;
  }

  async function openGateway(modules: Modules, client: RlnRestClient) {
    const progress: string[] = [];
    const gateway = modules.remote.createRemoteRlnWalletSessionGateway({
      createClient: async () => client,
      authenticate: async () => undefined,
      usdmTicker: modules.asset.ASSET.ticker,
      pinnedUsdmAssetId: modules.asset.ASSET.assetId,
      peerUri: null,
      channelWaitTimeoutMs: 10,
      channelPollIntervalMs: 1,
      wait: async () => undefined,
    });
    await gateway.openWallet(modules.remote.REMOTE_WALLET_ID, (_stage, message) => {
      progress.push(message);
    });
    return { gateway, progress };
  }

  test('pays a 20 USDT review only at precision 6, with the pinned id', async () => {
    const modules = loadWithTestUsdt();
    const client = fakeClient(null);
    const { gateway, progress } = await openGateway(modules, client);
    expect(client.findNiaAssetIdByTicker).not.toHaveBeenCalled();
    expect(progress).toContain('Checking your USDT (test) channel…');
    const reviewed = { payeePubkey: PEER, assetAmountBaseUnits: modules.asset.wholeToBaseUnits(20) };
    await expect(
      gateway.submitPayment({ invoice: 'lnbcrt1reviewed', expected: reviewed }),
    ).resolves.toMatchObject({ paymentHash: 'e'.repeat(64) });
    await expect(
      gateway.submitPayment({
        invoice: 'lnbcrt1reviewed',
        expected: { ...reviewed, assetAmountBaseUnits: 20 * 10 ** 8 },
      }),
    ).rejects.toMatchObject({ name: 'PaymentValidationError' });
    expect(client.sendPayment).toHaveBeenCalledTimes(1);
  });

  test('creates the receive invoice in precision-6 base units', async () => {
    const modules = loadWithTestUsdt();
    const client = fakeClient(null);
    const { gateway } = await openGateway(modules, client);
    await gateway.createUsdmInvoice(modules.asset.wholeToBaseUnits(20));
    expect(client.createLnInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ assetId: 'rgb:usdt-test', assetAmount: 20_000_000 }),
    );
  });

  test('fails closed when the USDT asset id cannot be resolved', async () => {
    const modules = loadWithTestUsdt(null);
    const client = fakeClient(null);
    const { gateway } = await openGateway(modules, client);
    expect(client.findNiaAssetIdByTicker).toHaveBeenCalledWith('USDT');
    await expect(
      gateway.submitPayment({
        invoice: 'lnbcrt1reviewed',
        expected: { payeePubkey: PEER, assetAmountBaseUnits: 20_000_000 },
      }),
    ).rejects.toMatchObject({ name: 'PaymentValidationError' });
    await expect(gateway.createUsdmInvoice(20_000_000)).rejects.toThrow(
      'the USDT (test) asset is not known to this node',
    );
    expect(client.sendPayment).not.toHaveBeenCalled();
  });
});
