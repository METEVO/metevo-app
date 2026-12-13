import * as FileSystem from 'expo-file-system/legacy';

import { ASSET } from '../../config/asset';

/**
 * On-device journal of settled payments, the data behind History and
 * Spending. It only knows payments this phone saw settle: the node's own
 * payment list is not exposed by the wallet gateway yet.
 */

export type PaymentDirection = 'sent' | 'received';
export type PaymentChannel = 'remote' | 'in-person';

export interface JournalEntry {
  id: string;
  paymentKey?: string;
  direction: PaymentDirection;
  amountUsdm: number;
  counterparty: string | null;
  channel: PaymentChannel;
  settledAt: string;
  demo: boolean;
  /** Absent on entries written before the asset was recorded: the legacy regtest asset. */
  assetId?: string;
}

export type NewJournalEntry = Omit<JournalEntry, 'id' | 'settledAt' | 'assetId'>;

export interface SpendingTotals {
  sentUsdm: number;
  receivedUsdm: number;
}

export interface SpendingSummary {
  week: SpendingTotals;
  month: SpendingTotals;
}

export const MAX_JOURNAL_ENTRIES = 200;

const JOURNAL_FILE = 'payment-journal.json';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;

function journalPath(): string {
  return `${FileSystem.documentDirectory ?? ''}${JOURNAL_FILE}`;
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    (entry.direction === 'sent' || entry.direction === 'received') &&
    typeof entry.amountUsdm === 'number' &&
    Number.isFinite(entry.amountUsdm) &&
    (entry.counterparty === null || typeof entry.counterparty === 'string') &&
    (entry.channel === 'remote' || entry.channel === 'in-person') &&
    typeof entry.settledAt === 'string' &&
    !Number.isNaN(Date.parse(entry.settledAt)) &&
    typeof entry.demo === 'boolean' &&
    (entry.assetId === undefined || typeof entry.assetId === 'string')
  );
}

/** Keeps only well-formed entries, newest first; anything else reads as empty. */
export function parseJournal(raw: string): JournalEntry[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const entries = Array.isArray(parsed) ? parsed :
      (typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).entries : null);
    if (!Array.isArray(entries)) {
      return [];
    }
    return entries
      .filter(isJournalEntry)
      .sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt));
  } catch {
    return [];
  }
}

/** With no active asset id configured every entry stays visible; otherwise legacy entries (no asset id) are hidden. */
export function entriesForAsset(
  entries: JournalEntry[],
  activeAssetId: string | null = ASSET.assetId,
): JournalEntry[] {
  if (activeAssetId === null) {
    return entries;
  }
  return entries.filter((entry) => entry.assetId === activeAssetId);
}

export function appendEntry(
  entries: JournalEntry[],
  entry: JournalEntry,
): JournalEntry[] {
  return [entry, ...entries].slice(0, MAX_JOURNAL_ENTRIES);
}

function totalsSince(entries: JournalEntry[], since: number): SpendingTotals {
  return entries
    .filter((entry) => Date.parse(entry.settledAt) >= since)
    .reduce<SpendingTotals>(
      (totals, entry) =>
        entry.direction === 'sent'
          ? { ...totals, sentUsdm: totals.sentUsdm + entry.amountUsdm }
          : { ...totals, receivedUsdm: totals.receivedUsdm + entry.amountUsdm },
      { sentUsdm: 0, receivedUsdm: 0 },
    );
}

/** Rolling windows: the last 7 days and the last 30 days. */
export function summarizeSpending(
  entries: JournalEntry[],
  now: Date = new Date(),
  activeAssetId: string | null = ASSET.assetId,
): SpendingSummary {
  const nowMs = now.getTime();
  const active = entriesForAsset(entries, activeAssetId);
  return {
    week: totalsSince(active, nowMs - WEEK_MS),
    month: totalsSince(active, nowMs - MONTH_MS),
  };
}

export async function listPayments(): Promise<JournalEntry[]> {
  const path = journalPath();
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) {
      return [];
    }
    return parseJournal(await FileSystem.readAsStringAsync(path));
  } catch (cause) {
    console.warn(
      '[metevo][journal] read failed:',
      cause instanceof Error ? cause.name : 'unknown',
    );
    return [];
  }
}

let pendingWrite: Promise<void> = Promise.resolve();

/**
 * Appends one settled payment. Writes are serialized so two payments
 * settling together never overwrite each other; a failed write is logged
 * and never breaks the payment flow that called it.
 */
export function recordSettledPayment(
  entry: NewJournalEntry,
  now: Date = new Date(),
  assetId: string | null = ASSET.assetId,
): Promise<void> {
  pendingWrite = pendingWrite.then(async () => {
    try {
      const path = journalPath();
      const info = await FileSystem.getInfoAsync(path);
      // A failed read must never overwrite durable deduplication keys.
      const raw = info.exists ? await FileSystem.readAsStringAsync(path) : null;
      let current: JournalEntry[] = [];
      let keys: string[] = [];
      if (raw !== null) {
        try {
          const stored = JSON.parse(raw);
          if (stored === null || typeof stored !== 'object') {
            throw new Error('invalid journal payload');
          }
          current = parseJournal(raw);
          const parsedKeys: unknown = Array.isArray(stored) ? [] : stored.paymentKeys;
          if (!Array.isArray(parsedKeys) || parsedKeys.some((key) => typeof key !== 'string')) {
            throw new Error('invalid journal keys');
          }
          keys = parsedKeys;
        } catch {
          // A corrupt journal file would otherwise drop every subsequent settle
          // forever. Rotate it aside and start fresh with a fixed log label.
          await FileSystem.moveAsync({ from: path, to: `${path}.corrupt` });
          console.warn('[metevo][journal] corrupt-file-rotated');
          current = [];
          keys = [];
        }
      }
      if (entry.paymentKey !== undefined &&
          (keys.includes(entry.paymentKey) || current.some((item) => item.paymentKey === entry.paymentKey))) return;
      const next = appendEntry(current, {
        ...entry,
        ...(assetId === null ? {} : { assetId }),
        id: entry.paymentKey ?? `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
        settledAt: now.toISOString(),
      });
      if (entry.paymentKey !== undefined) keys.push(entry.paymentKey);
      await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify({ version: 2, entries: next, paymentKeys: keys }));
      await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
    } catch (cause) {
      console.warn(
        '[metevo][journal] write failed:',
        cause instanceof Error ? cause.name : 'unknown',
      );
    }
  });
  return pendingWrite;
}
