import * as FileSystem from 'expo-file-system/legacy';
import { SimplePool } from 'nostr-tools/pool';
import type { Filter } from 'nostr-tools/filter';

import type { NostrEvent, NostrRelayPool, PublishResult } from './types';

export const RELAY_PUBLISH_TIMEOUT_MS = 6000;
/** NIP-59 randomizes gift wrap created_at up to two days into the past. */
export const GIFT_WRAP_BACKDATE_SECONDS = 2 * 24 * 3600;
const GIFT_WRAP_KIND = 1059;
// SimplePool's enableReconnect is left off: on reconnect it moves filter.since to the last event time and
// drops older events, which discards gift wraps whose created_at is randomized into the past.

/** The slice of SimplePool this module uses, so tests can inject a fake. */
export interface RelayPoolBackend {
  publish(relays: string[], event: NostrEvent, params?: { maxWait?: number }): Promise<string>[];
  subscribeMany(
    relays: string[],
    filter: Filter,
    params: { onevent: (event: NostrEvent) => void; onclose?: (reasons: Array<{ url: string; reason: string }>) => void },
  ): { close: (reason?: string) => void };
  destroy(): void;
}

export interface NostrRelayPoolOptions {
  createBackend?: () => RelayPoolBackend;
  publishTimeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('relay publish timed out')), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (cause) => { clearTimeout(timer); reject(cause); },
    );
  });
}

export function createNostrRelayPool(options: NostrRelayPoolOptions = {}): NostrRelayPool {
  const backend = (options.createBackend ?? (() => new SimplePool({ enablePing: true })))();
  const timeoutMs = options.publishTimeoutMs ?? RELAY_PUBLISH_TIMEOUT_MS;

  async function publishOnce(event: NostrEvent, relays: string[]): Promise<PublishResult> {
    const attempts = backend.publish(relays, event, { maxWait: timeoutMs });
    const outcomes = await Promise.allSettled(
      attempts.map((attempt) => withTimeout(attempt, timeoutMs)),
    );
    const result: PublishResult = { accepted: [], failed: [] };
    outcomes.forEach((outcome, index) => {
      (outcome.status === 'fulfilled' ? result.accepted : result.failed).push(relays[index]);
    });
    return result;
  }

  return {
    async publish(event, relays) {
      const first = await publishOnce(event, relays);
      if (first.failed.length === 0) {
        return first;
      }
      const retry = await publishOnce(event, first.failed);
      return {
        accepted: [...first.accepted, ...retry.accepted],
        failed: retry.failed,
      };
    },

    subscribeGiftWraps({ publicKey, relays, sinceSeconds, onEvent, onClose }) {
      const subscription = backend.subscribeMany(
        relays,
        {
          kinds: [GIFT_WRAP_KIND],
          '#p': [publicKey],
          since: Math.max(0, sinceSeconds - GIFT_WRAP_BACKDATE_SECONDS),
        },
        {
          onevent: onEvent,
          onclose: onClose && ((closes) => onClose(closes.map(({ url, reason }) => `${url}: ${reason}`))),
        },
      );
      return () => subscription.close('unsubscribed');
    },

    close() {
      backend.destroy();
    },
  };
}

export interface OutboxEntry {
  event: NostrEvent;
  relays: string[];
}

export interface NostrOutbox {
  enqueue(event: NostrEvent, relays: string[]): Promise<void>;
  /** Re-publishes every queued event; keeps only those no relay accepted. */
  flush(): Promise<void>;
  pending(): Promise<OutboxEntry[]>;
}

const OUTBOX_FILE = 'nostr-outbox.json';
export const MAX_OUTBOX_ENTRIES = 100;

function outboxPath(): string {
  return `${FileSystem.documentDirectory ?? ''}${OUTBOX_FILE}`;
}

async function readOutbox(): Promise<OutboxEntry[]> {
  try {
    const path = outboxPath();
    if (!(await FileSystem.getInfoAsync(path)).exists) {
      return [];
    }
    const parsed: unknown = JSON.parse(await FileSystem.readAsStringAsync(path));
    return Array.isArray(parsed) ? (parsed as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}

async function writeOutbox(entries: OutboxEntry[]): Promise<void> {
  const path = outboxPath();
  await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(entries));
  await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
}

/** Durable retry queue for events whose publish reached no relay. Call flush() on reconnect or app start. */
export function createNostrOutbox(pool: NostrRelayPool): NostrOutbox {
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    enqueue: (event, relays) =>
      serialized(async () => {
        const entries = await readOutbox();
        if (entries.some((entry) => entry.event.id === event.id)) {
          return;
        }
        await writeOutbox([...entries, { event, relays }].slice(-MAX_OUTBOX_ENTRIES));
      }),

    flush: () =>
      serialized(async () => {
        const entries = await readOutbox();
        const remaining: OutboxEntry[] = [];
        for (const entry of entries) {
          const result = await pool.publish(entry.event, entry.relays).catch(() => null);
          if (result === null || result.accepted.length === 0) {
            remaining.push(entry);
          }
        }
        await writeOutbox(remaining);
      }),

    pending: () => serialized(readOutbox),
  };
}
