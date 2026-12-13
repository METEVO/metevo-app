import * as SecureStore from 'expo-secure-store';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import { npubEncode } from 'nostr-tools/nip19';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';

import { HEX64_PATTERN, type NostrIdentity } from './types';

export const NOSTR_SECRET_STORE_KEY = 'metevo.nostr.secret.v1';

const NOSTR_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let cachedIdentity: Promise<NostrIdentity> | null = null;

/** @noble/* (used by nostr-tools) draws randomness from globalThis.crypto, which Hermes lacks. */
export function ensureCryptoRandom(): void {
  const existing = (globalThis as { crypto?: { getRandomValues?: unknown } }).crypto;
  if (typeof existing?.getRandomValues === 'function') {
    return;
  }
  const ExpoCrypto = require('expo-crypto') as typeof import('expo-crypto');
  const polyfill = { getRandomValues: ExpoCrypto.getRandomValues };
  Object.defineProperty(globalThis, 'crypto', {
    value: existing ? Object.assign(existing, polyfill) : polyfill,
    configurable: true,
    writable: true,
  });
}

function identityFromSecretKey(secretKey: Uint8Array): NostrIdentity {
  return { secretKey, publicKey: getPublicKey(secretKey) };
}

async function readOrCreateIdentity(): Promise<NostrIdentity> {
  const stored = await SecureStore.getItemAsync(NOSTR_SECRET_STORE_KEY, NOSTR_STORE_OPTIONS);
  if (stored !== null && HEX64_PATTERN.test(stored)) {
    return identityFromSecretKey(hexToBytes(stored));
  }
  ensureCryptoRandom();
  const secretKey = generateSecretKey();
  await SecureStore.setItemAsync(
    NOSTR_SECRET_STORE_KEY,
    bytesToHex(secretKey),
    NOSTR_STORE_OPTIONS,
  );
  return identityFromSecretKey(secretKey);
}

/** Generated once per install, kept in SecureStore, cached for the process. */
export function loadOrCreateNostrIdentity(): Promise<NostrIdentity> {
  cachedIdentity ??= readOrCreateIdentity().catch((cause) => {
    cachedIdentity = null;
    throw cause;
  });
  return cachedIdentity;
}

export function toNpub(publicKeyHex: string): string {
  return npubEncode(publicKeyHex);
}

/** Test seam: forgets the in-memory identity without touching SecureStore. */
export function resetNostrIdentityCache(): void {
  cachedIdentity = null;
}
