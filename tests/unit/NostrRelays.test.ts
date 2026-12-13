import {
  GIFT_WRAP_BACKDATE_SECONDS,
  createNostrOutbox,
  createNostrRelayPool,
  type RelayPoolBackend,
} from '../../src/services/metevo/nostr/relays';
import type { NostrEvent, NostrRelayPool } from '../../src/services/metevo/nostr/types';

let mockFiles: Record<string, string> = {};
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/docs/',
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => { mockFiles[to] = mockFiles[from]; delete mockFiles[from]; }),
  getInfoAsync: jest.fn(async (path: string) => ({ exists: path in mockFiles })),
  readAsStringAsync: jest.fn(async (path: string) => mockFiles[path]),
  writeAsStringAsync: jest.fn(async (path: string, value: string) => { mockFiles[path] = value; }),
}));

const EVENT = { id: 'e'.repeat(64), kind: 1059 } as unknown as NostrEvent;
const PUBKEY = 'ab'.repeat(32);

function fakeBackend(behaviour: Record<string, 'ok' | 'fail' | 'hang' | 'fail-once'>) {
  const calls: string[][] = [];
  const failedOnce = new Set<string>();
  const subscriptions: Array<{ filter: unknown; onevent: (e: NostrEvent) => void; onclose?: (reasons: Array<{ url: string; reason: string }>) => void; close: jest.Mock }> = [];
  const backend: RelayPoolBackend = {
    publish: (relays) => {
      calls.push(relays);
      return relays.map((relay) => {
        const mode = behaviour[relay];
        if (mode === 'hang') return new Promise<string>(() => undefined);
        if (mode === 'fail' || (mode === 'fail-once' && !failedOnce.has(relay) && failedOnce.add(relay))) {
          return Promise.reject(new Error('rejected'));
        }
        return Promise.resolve('ok');
      });
    },
    subscribeMany: (_relays, filter, params) => {
      const close = jest.fn();
      subscriptions.push({ filter, onevent: params.onevent, onclose: params.onclose, close });
      return { close };
    },
    destroy: jest.fn(),
  };
  return { backend, calls, subscriptions };
}

beforeEach(() => { mockFiles = {}; });

test('partial failure reports accepted and failed relays after one retry', async () => {
  const { backend, calls } = fakeBackend({ 'wss://a': 'ok', 'wss://b': 'fail' });
  const pool = createNostrRelayPool({ createBackend: () => backend });
  const result = await pool.publish(EVENT, ['wss://a', 'wss://b']);
  expect(result).toEqual({ accepted: ['wss://a'], failed: ['wss://b'] });
  expect(calls).toEqual([['wss://a', 'wss://b'], ['wss://b']]);
});

test('a relay failing once is recovered by the retry', async () => {
  const { backend } = fakeBackend({ 'wss://a': 'fail-once', 'wss://b': 'ok' });
  const pool = createNostrRelayPool({ createBackend: () => backend });
  const result = await pool.publish(EVENT, ['wss://a', 'wss://b']);
  expect(result.accepted.sort()).toEqual(['wss://a', 'wss://b']);
  expect(result.failed).toEqual([]);
});

test('a hanging relay times out and counts as failed', async () => {
  const { backend } = fakeBackend({ 'wss://a': 'ok', 'wss://slow': 'hang' });
  const pool = createNostrRelayPool({ createBackend: () => backend, publishTimeoutMs: 20 });
  const result = await pool.publish(EVENT, ['wss://a', 'wss://slow']);
  expect(result).toEqual({ accepted: ['wss://a'], failed: ['wss://slow'] });
});

test('gift wrap subscription backdates since by two days and unsubscribes', () => {
  const { backend, subscriptions } = fakeBackend({});
  const pool = createNostrRelayPool({ createBackend: () => backend });
  const received: NostrEvent[] = [];
  const unsubscribe = pool.subscribeGiftWraps({
    publicKey: PUBKEY,
    relays: ['wss://a'],
    sinceSeconds: 1_000_000,
    onEvent: (event) => received.push(event),
  });
  expect(subscriptions[0].filter).toEqual({
    kinds: [1059],
    '#p': [PUBKEY],
    since: 1_000_000 - GIFT_WRAP_BACKDATE_SECONDS,
  });
  subscriptions[0].onevent(EVENT);
  expect(received).toEqual([EVENT]);
  unsubscribe();
  expect(subscriptions[0].close).toHaveBeenCalled();
  pool.close();
  expect(backend.destroy).toHaveBeenCalled();
});

test('since never goes negative', () => {
  const { backend, subscriptions } = fakeBackend({});
  createNostrRelayPool({ createBackend: () => backend })
    .subscribeGiftWraps({ publicKey: PUBKEY, relays: ['wss://a'], sinceSeconds: 10, onEvent: jest.fn() });
  expect((subscriptions[0].filter as { since: number }).since).toBe(0);
});

test('outbox keeps events no relay accepted and drops delivered ones', async () => {
  const publish = jest.fn<ReturnType<NostrRelayPool['publish']>, Parameters<NostrRelayPool['publish']>>();
  const pool = { publish, subscribeGiftWraps: jest.fn(), close: jest.fn() } as NostrRelayPool;
  const outbox = createNostrOutbox(pool);
  await outbox.enqueue(EVENT, ['wss://a']);
  await outbox.enqueue(EVENT, ['wss://a']);
  expect(await outbox.pending()).toHaveLength(1);

  publish.mockResolvedValueOnce({ accepted: [], failed: ['wss://a'] });
  await outbox.flush();
  expect(await outbox.pending()).toHaveLength(1);

  publish.mockResolvedValueOnce({ accepted: ['wss://a'], failed: [] });
  await outbox.flush();
  expect(await outbox.pending()).toEqual([]);
});

test('gift wrap subscription passes the close callback through to the backend', () => {
  const { backend, subscriptions } = fakeBackend({});
  const pool = createNostrRelayPool({ createBackend: () => backend });
  const onClose = jest.fn();
  pool.subscribeGiftWraps({ publicKey: PUBKEY, relays: ['wss://a'], sinceSeconds: 1_000_000, onEvent: jest.fn(), onClose });
  subscriptions[0].onclose?.([{ url: 'wss://a', reason: 'closed by caller' }]);
  expect(onClose).toHaveBeenCalledWith(['wss://a: closed by caller']);
});
