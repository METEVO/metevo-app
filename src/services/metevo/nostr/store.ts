import * as FileSystem from 'expo-file-system/legacy';

import type {
  InvoiceRequestRecord,
  InvoiceRequestState,
  InvoiceRequestStore,
} from './types';

export const MAX_SEEN_RUMORS = 500;
const STORE_VERSION = 1;
const STORE_FILE = 'invoice-requests.json';

const LEGAL_TRANSITIONS: Record<InvoiceRequestState, readonly InvoiceRequestState[]> = {
  requested: ['answered', 'declined', 'expired', 'failed'],
  answered: ['paying', 'declined', 'expired', 'failed'],
  paying: ['paid', 'failed'],
  paid: [],
  declined: [],
  expired: [],
  failed: [],
};

type TransitionPatch = Partial<Pick<InvoiceRequestRecord, 'invoice' | 'paymentHash'>>;

interface StoreSnapshot {
  version: number;
  records: Record<string, InvoiceRequestRecord>;
  seenRumors: string[];
}

export function isLegalTransition(from: InvoiceRequestState, to: InvoiceRequestState): boolean {
  return from === to || LEGAL_TRANSITIONS[from].includes(to);
}

/** Pure: same state returns the record untouched (idempotent); illegal moves throw. */
export function applyTransition(
  record: InvoiceRequestRecord,
  next: InvoiceRequestState,
  patch: TransitionPatch = {},
  now: number = Date.now(),
): InvoiceRequestRecord {
  if (record.state === next) {
    return record;
  }
  if (!isLegalTransition(record.state, next)) {
    throw new Error(`Illegal invoice request transition ${record.state} -> ${next}`);
  }
  return { ...record, ...patch, state: next, updatedAt: now };
}

function storePath(): string {
  return `${FileSystem.documentDirectory ?? ''}${STORE_FILE}`;
}

function emptySnapshot(): StoreSnapshot {
  return { version: STORE_VERSION, records: {}, seenRumors: [] };
}

function parseSnapshot(raw: string): StoreSnapshot {
  let parsed: Partial<StoreSnapshot> | null;
  try {
    parsed = JSON.parse(raw) as Partial<StoreSnapshot> | null;
  } catch {
    throw new Error('invoice request store is corrupt');
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    typeof parsed.records !== 'object' ||
    parsed.records === null
  ) {
    throw new Error('invoice request store is corrupt');
  }
  return {
    version: STORE_VERSION,
    records: parsed.records,
    seenRumors: Array.isArray(parsed.seenRumors)
      ? parsed.seenRumors.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

async function readSnapshot(): Promise<StoreSnapshot> {
  const path = storePath();
  if (!(await FileSystem.getInfoAsync(path)).exists) {
    return emptySnapshot();
  }
  return parseSnapshot(await FileSystem.readAsStringAsync(path));
}

async function writeSnapshot(snapshot: StoreSnapshot): Promise<void> {
  const path = storePath();
  await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(snapshot));
  await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
}

export function createInvoiceRequestStore(): InvoiceRequestStore {
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    get: (requestId) => serialized(async () => (await readSnapshot()).records[requestId] ?? null),

    list: () =>
      serialized(async () =>
        Object.values((await readSnapshot()).records).sort((a, b) => b.updatedAt - a.updatedAt),
      ),

    save: (record) =>
      serialized(async () => {
        const snapshot = await readSnapshot();
        const existing = snapshot.records[record.requestId];
        if (existing && !isLegalTransition(existing.state, record.state)) {
          throw new Error(`Illegal invoice request transition ${existing.state} -> ${record.state}`);
        }
        snapshot.records[record.requestId] = record;
        await writeSnapshot(snapshot);
      }),

    transition: (requestId, next, patch) =>
      serialized(async () => {
        const snapshot = await readSnapshot();
        const existing = snapshot.records[requestId];
        if (!existing) {
          throw new Error(`Unknown invoice request ${requestId}`);
        }
        const updated = applyTransition(existing, next, patch);
        if (updated !== existing) {
          snapshot.records[requestId] = updated;
          await writeSnapshot(snapshot);
        }
        return updated;
      }),

    markRumorSeen: (rumorId) =>
      serialized(async () => {
        const snapshot = await readSnapshot();
        if (snapshot.seenRumors.includes(rumorId)) {
          return false;
        }
        snapshot.seenRumors = [...snapshot.seenRumors, rumorId].slice(-MAX_SEEN_RUMORS);
        await writeSnapshot(snapshot);
        return true;
      }),
  };
}
