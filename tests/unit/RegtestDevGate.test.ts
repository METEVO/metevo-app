const DEVICE_CONFIG = {
  lspApiUrl: 'http://127.0.0.1:8080',
  lspBearerToken: 'test-token',
  bitcoindRpcHost: '127.0.0.1',
  bitcoindRpcPort: 18443,
  bitcoindRpcUsername: 'regtest',
  bitcoindRpcPassword: 'test-only-password',
  rgbIndexerUrl: '127.0.0.1:50001',
  rgbProxyEndpoint: 'rpc://127.0.0.1:3000/json-rpc',
};

const mockAuthenticate = jest.fn(async () => ({ success: true }));
const mockEnrolledLevel = jest.fn(async () => 1);
let mockDeviceConfig: object = DEVICE_CONFIG;

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  authenticateAsync: mockAuthenticate,
  getEnrolledLevelAsync: mockEnrolledLevel,
}));
jest.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1 }));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/tmp/dev-gate-test/',
  readAsStringAsync: jest.fn(async () => JSON.stringify(mockDeviceConfig)),
}));

const originalEnv = process.env;
const globalWithDev = globalThis as { __DEV__?: boolean };
const originalDev = globalWithDev.__DEV__;

afterEach(() => {
  process.env = originalEnv;
  if (originalDev === undefined) {
    delete globalWithDev.__DEV__;
  } else {
    globalWithDev.__DEV__ = originalDev;
  }
  mockDeviceConfig = DEVICE_CONFIG;
  mockAuthenticate.mockClear();
  mockEnrolledLevel.mockResolvedValue(1);
});

function loadWith(dev: boolean, env: Record<string, string>) {
  jest.resetModules();
  globalWithDev.__DEV__ = dev;
  const network = env.EXPO_PUBLIC_WALLET_NETWORK ?? 'regtest';
  process.env = {
    ...originalEnv,
    ...(network === 'regtest' ? {} : { EXPO_PUBLIC_ASSET_ID: 'rgb:test-asset' }),
    ...env,
  };
  return {
    secureStore: require('../../src/services/metevo/secure-store'),
    deviceConfig: require('../../src/services/metevo/deviceConfig'),
  };
}

describe('regtest __DEV__ gate', () => {
  test.each(['regtest', 'signet', 'testnet'])(
    'prompts the owner in release builds on %s',
    async (network) => {
      const { secureStore } = loadWith(false, { EXPO_PUBLIC_WALLET_NETWORK: network });

      await secureStore.requireOwnerPresence('open');

      expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['signet', 'testnet'])(
    'prompts the owner in dev builds on %s',
    async (network) => {
      const { secureStore } = loadWith(true, { EXPO_PUBLIC_WALLET_NETWORK: network });

      await secureStore.requireOwnerPresence('open');

      expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    },
  );

  test('prompts the owner in dev regtest builds when EXPO_PUBLIC_WALLET_AUTH is on', async () => {
    const { secureStore } = loadWith(true, {
      EXPO_PUBLIC_WALLET_NETWORK: 'regtest',
      EXPO_PUBLIC_WALLET_AUTH: 'true',
    });

    await secureStore.requireOwnerPresence('open');

    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
  });

  test('skips the prompt only in dev regtest builds with auth off', async () => {
    const { secureStore } = loadWith(true, { EXPO_PUBLIC_WALLET_NETWORK: 'regtest' });

    await secureStore.requireOwnerPresence('open');

    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  test('refuses a device without screen lock outside regtest', async () => {
    mockEnrolledLevel.mockResolvedValue(0);
    const { secureStore } = loadWith(false, { EXPO_PUBLIC_WALLET_NETWORK: 'signet' });

    await expect(secureStore.requireOwnerPresence('open')).rejects.toThrow('no biometric');
  });

  test.each([
    { regtestMnemonic: 'fake test seed, never a real one' },
    { regtestClearFenceOnce: true },
  ])('rejects a device config carrying %o in release builds', async (overrideField) => {
    mockDeviceConfig = { ...DEVICE_CONFIG, ...overrideField };
    const { deviceConfig } = loadWith(false, { EXPO_PUBLIC_WALLET_NETWORK: 'regtest' });

    await expect(deviceConfig.loadDeviceWalletConfig()).rejects.toThrow('regtest dev-only fields');
  });

  test.each([
    { regtestMnemonic: 'fake test seed, never a real one' },
    { regtestClearFenceOnce: true },
  ])('rejects a device config carrying %o outside regtest even in dev', async (overrideField) => {
    mockDeviceConfig = { ...DEVICE_CONFIG, ...overrideField };
    const { deviceConfig } = loadWith(true, { EXPO_PUBLIC_WALLET_NETWORK: 'signet' });

    await expect(deviceConfig.loadDeviceWalletConfig()).rejects.toThrow('regtest dev-only fields');
  });

  test('accepts regtest config overrides in dev regtest builds', async () => {
    mockDeviceConfig = {
      ...DEVICE_CONFIG,
      regtestMnemonic: 'fake test seed, never a real one',
      regtestClearFenceOnce: true,
    };
    const { deviceConfig } = loadWith(true, { EXPO_PUBLIC_WALLET_NETWORK: 'regtest' });

    const loaded = await deviceConfig.loadDeviceWalletConfig();
    expect(loaded.regtestMnemonic).toBe('fake test seed, never a real one');
    expect(loaded.regtestClearFenceOnce).toBe(true);
  });
});
