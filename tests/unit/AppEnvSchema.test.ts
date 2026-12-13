import { appEnvSchema } from '../../src/config/schema';

function issuesFor(env: Record<string, string>): string[] {
  const parsed = appEnvSchema.safeParse(env);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('wallet env validation', () => {
  test('remote mode requires a node URL', () => {
    expect(issuesFor({ EXPO_PUBLIC_WALLET_MODE: 'remote' })).toEqual([
      'EXPO_PUBLIC_RLN_NODE_URL: required when EXPO_PUBLIC_WALLET_MODE=remote',
    ]);
  });

  test('remote mode accepts a plain http URL in dev', () => {
    expect(
      issuesFor({
        EXPO_PUBLIC_WALLET_MODE: 'remote',
        EXPO_PUBLIC_RLN_NODE_URL: 'http://localhost:3001',
      }),
    ).toEqual([]);
  });

  test('prod rejects a cleartext node URL', () => {
    expect(
      issuesFor({
        EXPO_PUBLIC_METEVO_ENV: 'prod',
        EXPO_PUBLIC_WALLET_MODE: 'remote',
        EXPO_PUBLIC_RLN_NODE_URL: 'http://node.example:3001',
      }),
    ).toEqual(['EXPO_PUBLIC_RLN_NODE_URL: must use https:// in prod']);
  });

  test('prod accepts a TLS node URL', () => {
    expect(
      issuesFor({
        EXPO_PUBLIC_METEVO_ENV: 'prod',
        EXPO_PUBLIC_WALLET_MODE: 'remote',
        EXPO_PUBLIC_RLN_NODE_URL: 'https://node.example',
      }),
    ).toEqual([]);
  });

  test('an empty optional peer URI counts as unset, a malformed one fails', () => {
    expect(issuesFor({ EXPO_PUBLIC_RLN_PEER_URI: '' })).toEqual([]);
    expect(issuesFor({ EXPO_PUBLIC_RLN_PEER_URI: 'not-a-peer' })).toHaveLength(1);
  });

  test('mainnet is refused for the alpha', () => {
    expect(appEnvSchema.safeParse({ EXPO_PUBLIC_WALLET_NETWORK: 'mainnet' }).success).toBe(false);
    expect(appEnvSchema.safeParse({ EXPO_PUBLIC_WALLET_NETWORK: 'regtest' }).success).toBe(true);
  });

  test('wasm mode is no longer accepted', () => {
    const parsed = appEnvSchema.safeParse({ EXPO_PUBLIC_WALLET_MODE: 'wasm' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toHaveLength(1);
      expect(parsed.error.issues[0].path).toEqual(['EXPO_PUBLIC_WALLET_MODE']);
    }
  });

  test('wallet biometrics default to off (the remote node holds the keys)', () => {
    const parsed = appEnvSchema.safeParse({});
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.EXPO_PUBLIC_WALLET_AUTH).toBe(false);
  });
});

function parsedEnv(env: Record<string, string>) {
  const parsed = appEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

describe('asset and transport flags', () => {
  test('unset flags keep the regtest USDm flow', () => {
    const env = parsedEnv({});
    expect(env.EXPO_PUBLIC_ASSET_TICKER).toBeUndefined();
    expect(env.EXPO_PUBLIC_ASSET_ID).toBeUndefined();
    expect(env.EXPO_PUBLIC_ASSET_PRECISION).toBe(8);
    expect(env.EXPO_PUBLIC_RLN_USDM_TICKER).toBe('USDM');
    expect(env.EXPO_PUBLIC_SWAP_MAKER_URL).toBeUndefined();
    expect(env.EXPO_PUBLIC_NOSTR_RELAYS).toEqual([]);
    expect(env.EXPO_PUBLIC_INVOICE_TRANSPORT).toBe('lsp');
  });

  test('empty template values count as unset', () => {
    const env = parsedEnv({
      EXPO_PUBLIC_ASSET_TICKER: '',
      EXPO_PUBLIC_ASSET_ID: '  ',
      EXPO_PUBLIC_ASSET_PRECISION: '',
      EXPO_PUBLIC_SWAP_MAKER_URL: '',
      EXPO_PUBLIC_NOSTR_RELAYS: '',
    });
    expect(env.EXPO_PUBLIC_ASSET_TICKER).toBeUndefined();
    expect(env.EXPO_PUBLIC_ASSET_ID).toBeUndefined();
    expect(env.EXPO_PUBLIC_ASSET_PRECISION).toBe(8);
    expect(env.EXPO_PUBLIC_SWAP_MAKER_URL).toBeUndefined();
    expect(env.EXPO_PUBLIC_NOSTR_RELAYS).toEqual([]);
  });

  test('the Mutinynet profile parses', () => {
    const env = parsedEnv({
      EXPO_PUBLIC_WALLET_MODE: 'remote',
      EXPO_PUBLIC_WALLET_NETWORK: 'signet',
      EXPO_PUBLIC_RLN_NODE_URL: 'http://localhost:3001',
      EXPO_PUBLIC_ASSET_TICKER: 'USDT',
      EXPO_PUBLIC_ASSET_ID: 'rgb:test-asset-id',
      EXPO_PUBLIC_ASSET_PRECISION: '6',
      EXPO_PUBLIC_SWAP_MAKER_URL: 'https://api.signet.kaleidoswap.com',
      EXPO_PUBLIC_NOSTR_RELAYS: 'wss://relay.damus.io,wss://nos.lol',
      EXPO_PUBLIC_INVOICE_TRANSPORT: 'nostr',
    });
    expect(env.EXPO_PUBLIC_ASSET_TICKER).toBe('USDT');
    expect(env.EXPO_PUBLIC_ASSET_ID).toBe('rgb:test-asset-id');
    expect(env.EXPO_PUBLIC_ASSET_PRECISION).toBe(6);
    expect(env.EXPO_PUBLIC_SWAP_MAKER_URL).toBe('https://api.signet.kaleidoswap.com');
    expect(env.EXPO_PUBLIC_INVOICE_TRANSPORT).toBe('nostr');
  });

  test.each(['0', '6', '8'])('precision %s is accepted', (precision) => {
    expect(parsedEnv({ EXPO_PUBLIC_ASSET_PRECISION: precision }).EXPO_PUBLIC_ASSET_PRECISION).toBe(
      Number(precision),
    );
  });

  test.each(['-1', '9', '6.5', 'six'])('precision %s is refused', (precision) => {
    const issues = issuesFor({ EXPO_PUBLIC_ASSET_PRECISION: precision });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^EXPO_PUBLIC_ASSET_PRECISION: /);
  });

  test('relays are trimmed and empty entries dropped', () => {
    expect(
      parsedEnv({ EXPO_PUBLIC_NOSTR_RELAYS: ' wss://relay.damus.io , ,wss://nos.lol,' })
        .EXPO_PUBLIC_NOSTR_RELAYS,
    ).toEqual(['wss://relay.damus.io', 'wss://nos.lol']);
  });

  test('a relay that is not a wss:// URL is refused', () => {
    expect(issuesFor({ EXPO_PUBLIC_NOSTR_RELAYS: 'wss://nos.lol,https://relay.damus.io' })).toEqual([
      'EXPO_PUBLIC_NOSTR_RELAYS.1: must be a wss:// URL (ws:// only for localhost or 127.0.0.1)',
    ]);
    expect(issuesFor({ EXPO_PUBLIC_NOSTR_RELAYS: 'not a url' })).toHaveLength(1);
  });

  test('ws:// is accepted only for localhost and 127.0.0.1', () => {
    expect(
      parsedEnv({ EXPO_PUBLIC_NOSTR_RELAYS: 'ws://localhost:7777,ws://127.0.0.1:7777,wss://nos.lol' })
        .EXPO_PUBLIC_NOSTR_RELAYS,
    ).toEqual(['ws://localhost:7777', 'ws://127.0.0.1:7777', 'wss://nos.lol']);
    expect(issuesFor({ EXPO_PUBLIC_NOSTR_RELAYS: 'ws://relay.example.com' })).toHaveLength(1);
    expect(issuesFor({ EXPO_PUBLIC_NOSTR_RELAYS: 'ws://localhost.evil.com' })).toHaveLength(1);
    expect(issuesFor({ EXPO_PUBLIC_NOSTR_RELAYS: 'ws://192.168.1.5:7777' })).toHaveLength(1);
  });

  test('invoice transport accepts only lsp or nostr', () => {
    expect(parsedEnv({ EXPO_PUBLIC_INVOICE_TRANSPORT: 'lsp' }).EXPO_PUBLIC_INVOICE_TRANSPORT).toBe('lsp');
    expect(issuesFor({ EXPO_PUBLIC_INVOICE_TRANSPORT: 'email' })).toHaveLength(1);
  });

  test('nostr transport needs at least one relay', () => {
    expect(issuesFor({ EXPO_PUBLIC_INVOICE_TRANSPORT: 'nostr' })).toEqual([
      'EXPO_PUBLIC_NOSTR_RELAYS: at least one relay is required when EXPO_PUBLIC_INVOICE_TRANSPORT=nostr',
    ]);
  });

  test('a malformed maker URL is refused', () => {
    expect(issuesFor({ EXPO_PUBLIC_SWAP_MAKER_URL: 'api.signet.kaleidoswap.com' })).toHaveLength(1);
  });

  test('both asset ids may be set only when they match', () => {
    expect(
      issuesFor({ EXPO_PUBLIC_ASSET_ID: 'rgb:same', EXPO_PUBLIC_RLN_USDM_ASSET_ID: 'rgb:same' }),
    ).toEqual([]);
    expect(issuesFor({ EXPO_PUBLIC_ASSET_ID: 'rgb:only-new' })).toEqual([]);
    expect(issuesFor({ EXPO_PUBLIC_RLN_USDM_ASSET_ID: 'rgb:only-legacy' })).toEqual([]);
    expect(
      issuesFor({ EXPO_PUBLIC_ASSET_ID: 'rgb:usdt', EXPO_PUBLIC_RLN_USDM_ASSET_ID: 'rgb:usdm' }),
    ).toEqual(['EXPO_PUBLIC_ASSET_ID: must equal EXPO_PUBLIC_RLN_USDM_ASSET_ID when both are set']);
  });
});
