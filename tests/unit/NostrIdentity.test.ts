import { generateSecretKey } from 'nostr-tools/pure';

import {
  NOSTR_SECRET_STORE_KEY,
  ensureCryptoRandom,
  loadOrCreateNostrIdentity,
  resetNostrIdentityCache,
  toNpub,
} from '../../src/services/metevo/nostr/identity';

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => { mockStore.set(key, value); }),
}));
jest.mock('expo-crypto', () => ({ getRandomValues: jest.fn() }));

beforeEach(() => {
  mockStore.clear();
  resetNostrIdentityCache();
  jest.clearAllMocks();
});

test('identity is created once and reused from memory', async () => {
  const first = await loadOrCreateNostrIdentity();
  const second = await loadOrCreateNostrIdentity();
  expect(second).toBe(first);
  expect(first.publicKey).toMatch(/^[0-9a-f]{64}$/);
  expect(first.secretKey).toHaveLength(32);
  expect(mockStore.get(NOSTR_SECRET_STORE_KEY)).toHaveLength(64);
});

test('after a restart the stored key yields the same identity', async () => {
  const first = await loadOrCreateNostrIdentity();
  resetNostrIdentityCache();
  const again = await loadOrCreateNostrIdentity();
  expect(again.publicKey).toBe(first.publicKey);
  expect(Array.from(again.secretKey)).toEqual(Array.from(first.secretKey));
});

test('a corrupt stored secret is replaced by a fresh key', async () => {
  mockStore.set(NOSTR_SECRET_STORE_KEY, 'not-hex');
  const identity = await loadOrCreateNostrIdentity();
  expect(mockStore.get(NOSTR_SECRET_STORE_KEY)).not.toBe('not-hex');
  expect(identity.publicKey).toHaveLength(64);
});

test('npub helper encodes the public key', () => {
  expect(toNpub(generateSecretKey().length ? 'ab'.repeat(32) : '')).toMatch(/^npub1/);
});

test('ensureCryptoRandom leaves an existing getRandomValues alone', () => {
  const before = globalThis.crypto.getRandomValues;
  ensureCryptoRandom();
  expect(globalThis.crypto.getRandomValues).toBe(before);
});
