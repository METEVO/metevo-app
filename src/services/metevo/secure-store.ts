import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';

import { ENV } from '../../config/env';
import { regtestDevHooksEnabled } from '../../config/regtestDev';

/**
 * Device secure store for METEVO wallet secrets.
 *
 * Hardening rules (WDK requirement):
 *  - Seeds and node keys live ONLY in the device secure store (Keychain on
 *    iOS, Keystore/EncryptedSharedPreferences on Android). They are never
 *    written to AsyncStorage, SQLite, the WDK dataDir or any log.
 *  - Callers ask for a biometric / device-credential unlock before reading a
 *    seed (see requireOwnerPresence). The stored entry itself is not
 *    hardware-gated.
 *  - The WDK secret manager holds the mnemonic in memory only while the node
 *    runs; the dataDir keeps channel state but never seed material.
 *
 * Multi-wallet model: one account, many named wallets. The index stores
 * only non-secret metadata (id, name, createdAt); each seed lives in its
 * own entry.
 */

export interface StoredWalletMeta {
  id: string;
  name: string;
  createdAt: string;
}

const WALLET_INDEX_KEY = 'metevo.wallets.index';
const walletSeedKey = (id: string) => `metevo.wallet.${id}.mnemonic`;
const WALLET_PRESENT_KEY = 'metevo.wallet.present';

/**
 * Pre-multi-wallet keys. A device that created a wallet before the
 * multi-wallet model keeps its seed under the legacy key; it migrates into
 * the index as the first wallet without any data movement.
 */
const LEGACY_MNEMONIC_KEY = 'metevo.wallet.mnemonic';

const BIOMETRIC_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export class SecureWalletStoreError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'SecureWalletStoreError';
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export async function deviceSupportsBiometrics(): Promise<boolean> {
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const enrolled = await LocalAuthentication.isEnrolledAsync();
  return hasHardware && enrolled;
}

/** False when the device has no PIN, pattern, password or biometric set. */
export async function hasDeviceLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

export async function authenticateToAccessSecrets(reason: string): Promise<void> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: reason,
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });
  if (!result.success) {
    throw new SecureWalletStoreError('biometric authentication failed or was cancelled');
  }
}

/**
 * Asks the owner to unlock before a seed is touched. Skipping the prompt is
 * limited to dev regtest builds without EXPO_PUBLIC_WALLET_AUTH; a device
 * without any screen lock is accepted only on regtest with auth off.
 */
export async function requireOwnerPresence(reason: string): Promise<void> {
  if (regtestDevHooksEnabled() && !ENV.EXPO_PUBLIC_WALLET_AUTH) {
    return;
  }
  if (await hasDeviceLock()) {
    await authenticateToAccessSecrets(reason);
    return;
  }
  if (ENV.EXPO_PUBLIC_WALLET_AUTH || ENV.EXPO_PUBLIC_WALLET_NETWORK !== 'regtest' || !regtestDevHooksEnabled()) {
    throw new SecureWalletStoreError(
      'no biometric hardware or no credentials enrolled; enroll a fingerprint/face or device PIN first',
    );
  }
}

async function readIndex(): Promise<StoredWalletMeta[]> {
  const raw = await SecureStore.getItemAsync(WALLET_INDEX_KEY, BIOMETRIC_OPTIONS);
  if (raw === null) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    // An empty answer here would make the app create a new wallet over it.
    throw new SecureWalletStoreError('the wallet index on this phone is damaged; it was left untouched');
  }
  return parsed as StoredWalletMeta[];
}

async function writeIndex(wallets: StoredWalletMeta[]): Promise<void> {
  await SecureStore.setItemAsync(
    WALLET_INDEX_KEY,
    JSON.stringify(wallets),
    BIOMETRIC_OPTIONS,
  );
}

/** One-time bridge: a pre-multi-wallet seed becomes the first wallet. */
async function migrateLegacyWalletIfNeeded(): Promise<void> {
  const index = await readIndex();
  if (index.length > 0) {
    return;
  }
  const legacy = await SecureStore.getItemAsync(LEGACY_MNEMONIC_KEY, BIOMETRIC_OPTIONS);
  if (legacy === null) {
    return;
  }
  await writeIndex([
    { id: 'legacy', name: 'Everyday wallet', createdAt: new Date().toISOString() },
  ]);
}

export async function listWallets(): Promise<StoredWalletMeta[]> {
  await migrateLegacyWalletIfNeeded();
  return readIndex();
}

export async function walletExistsOnDevice(): Promise<boolean> {
  await migrateLegacyWalletIfNeeded();
  return (await readIndex()).length > 0;
}

/**
 * Full creation path for one named wallet:
 *  1. require the owner to unlock the device,
 *  2. generate (or accept) a BIP-39 mnemonic,
 *  3. store the seed under the wallet id, then append the index entry.
 * Returns nothing sensitive.
 */
export async function createWalletEntry(
  name: string,
  generateMnemonic: () => Promise<string> | string,
): Promise<StoredWalletMeta> {
  await requireOwnerPresence('Set up your METEVO wallet');
  const mnemonic = await generateMnemonic();

  const id = `w-${Date.now()}`;
  await SecureStore.setItemAsync(walletSeedKey(id), mnemonic, BIOMETRIC_OPTIONS);

  const index = await readIndex();
  const entry: StoredWalletMeta = {
    id,
    name: name.trim().length > 0 ? name.trim() : 'Everyday wallet',
    createdAt: new Date().toISOString(),
  };
  await writeIndex([...index, entry]);
  return entry;
}

export async function readWalletMnemonicById(id: string): Promise<string | null> {
  if (id === 'legacy') {
    return SecureStore.getItemAsync(LEGACY_MNEMONIC_KEY, BIOMETRIC_OPTIONS);
  }
  return SecureStore.getItemAsync(walletSeedKey(id), BIOMETRIC_OPTIONS);
}
