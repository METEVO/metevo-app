import {
  WalletConfigError,
  loadDeviceWalletConfig,
  loadRemoteDeviceWalletConfig,
} from '../../src/services/metevo/deviceConfig';

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/tmp/device-config-test/',
  readAsStringAsync: jest.fn(async () => mockFileContent),
}));

const VALID_CONFIG = {
  lspApiUrl: 'http://127.0.0.1:8080',
  lspBearerToken: 'test-token',
  lspPeerUri: `02${'c'.repeat(64)}@127.0.0.1:9735`,
  bitcoindRpcHost: '127.0.0.1',
  bitcoindRpcPort: 18443,
  bitcoindRpcUsername: 'regtest',
  bitcoindRpcPassword: 'test-only-password',
  rgbIndexerUrl: '127.0.0.1:50001',
  rgbProxyEndpoint: 'rpc://127.0.0.1:3000/json-rpc',
  nativeLibraryDir: '/data/app/~~test/app.metevo.wallet-test/lib/arm64',
};

const MUTINYNET_INDEXER_URL = 'https://esplora.signet.kaleidoswap.com';
const MUTINYNET_PROXY_ENDPOINT = 'rpcs://proxy.iriswallet.com/0.2/json-rpc';

let mockFileContent = JSON.stringify(VALID_CONFIG);

const mockedFileSystem = jest.mocked(require('expo-file-system/legacy'));

describe('loadDeviceWalletConfig', () => {
  beforeEach(() => {
    mockFileContent = JSON.stringify(VALID_CONFIG);
    mockedFileSystem.readAsStringAsync.mockClear();
  });

  test('returns the parsed configuration for a valid file', async () => {
    const config = await loadDeviceWalletConfig();
    expect(config).toEqual(VALID_CONFIG);
  });

  test('fails fast with a provisioning hint when the file is missing', async () => {
    mockedFileSystem.readAsStringAsync.mockRejectedValueOnce(new Error('ENOENT'));

    const error = await loadDeviceWalletConfig().then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WalletConfigError);
    expect((error as Error).message).toContain('push metevo-wallet-config.json');
  });

  test('rejects content that is not valid JSON', async () => {
    mockFileContent = 'not json at all';

    const error = await loadDeviceWalletConfig().then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WalletConfigError);
    expect((error as Error).message).toContain('valid JSON');
  });

  test('reports invalid fields by path without leaking values', async () => {
    mockFileContent = JSON.stringify({
      ...VALID_CONFIG,
      lspApiUrl: 'not-a-url',
      lspBearerToken: 'super-secret-regtest-token-value',
      lspPeerUri: 'not-a-peer-uri',
      unexpectedKey: true,
    });

    const error = await loadDeviceWalletConfig().then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WalletConfigError);
    const message = (error as Error).message;
    expect(message).toContain('lspApiUrl');
    expect(message).toContain('unexpectedKey');
    expect(message).not.toContain('super-secret-regtest-token-value');
  });

  test('rejects an RGB proxy endpoint that is not an RGB transport URL', async () => {
    mockFileContent = JSON.stringify({
      ...VALID_CONFIG,
      rgbProxyEndpoint: 'http://127.0.0.1:3001',
    });

    await expect(loadDeviceWalletConfig()).rejects.toThrow('rpc:// or rpcs://');
  });
});

describe('Mutinynet device config', () => {
  test('the full config accepts the Mutinynet indexer URL and TLS proxy', async () => {
    const mutinynetConfig = {
      ...VALID_CONFIG,
      rgbIndexerUrl: MUTINYNET_INDEXER_URL,
      rgbProxyEndpoint: MUTINYNET_PROXY_ENDPOINT,
    };
    mockFileContent = JSON.stringify(mutinynetConfig);

    await expect(loadDeviceWalletConfig()).resolves.toEqual(mutinynetConfig);
  });

  test('remote mode needs no LSP or bitcoind fields', async () => {
    const remoteConfig = {
      rgbIndexerUrl: MUTINYNET_INDEXER_URL,
      rgbProxyEndpoint: MUTINYNET_PROXY_ENDPOINT,
    };
    mockFileContent = JSON.stringify(remoteConfig);

    await expect(loadRemoteDeviceWalletConfig()).resolves.toEqual(remoteConfig);
  });

  test('the wdk loader still requires the LSP and bitcoind fields', async () => {
    mockFileContent = JSON.stringify({
      rgbIndexerUrl: MUTINYNET_INDEXER_URL,
      rgbProxyEndpoint: MUTINYNET_PROXY_ENDPOINT,
    });

    const error = await loadDeviceWalletConfig().then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WalletConfigError);
    const message = (error as Error).message;
    expect(message).toContain('lspApiUrl');
    expect(message).toContain('bitcoindRpcHost');
  });

  test('remote mode accepts the regtest config unchanged', async () => {
    mockFileContent = JSON.stringify(VALID_CONFIG);

    await expect(loadRemoteDeviceWalletConfig()).resolves.toEqual(VALID_CONFIG);
  });

  test('remote mode refuses an LSP URL without its bearer token', async () => {
    mockFileContent = JSON.stringify({
      lspApiUrl: 'https://lsp.example',
      rgbIndexerUrl: MUTINYNET_INDEXER_URL,
      rgbProxyEndpoint: MUTINYNET_PROXY_ENDPOINT,
    });

    await expect(loadRemoteDeviceWalletConfig()).rejects.toThrow('lspBearerToken');
  });

  test('remote mode still rejects unknown keys and a non-RGB proxy', async () => {
    mockFileContent = JSON.stringify({
      rgbIndexerUrl: MUTINYNET_INDEXER_URL,
      rgbProxyEndpoint: 'https://proxy.iriswallet.com/0.2/json-rpc',
      unexpectedKey: true,
    });

    const error = await loadRemoteDeviceWalletConfig().then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WalletConfigError);
    const message = (error as Error).message;
    expect(message).toContain('rpc:// or rpcs://');
    expect(message).toContain('unexpectedKey');
  });
});
