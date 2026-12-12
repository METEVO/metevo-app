import * as FileSystem from 'expo-file-system/legacy';

import { ENV } from '../../config/env';
import { NewJournalEntry, recordSettledPayment } from './paymentJournal';
import { watchPaymentToTerminal } from './transferWatcher';
import { PaymentNetworkStatus } from './wallet-gateway';

const INVOICE_LIFETIME_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 5_000;
const PENDING_FILE = 'pending-settlements.json';

type CheckPayment = (paymentHash: string) => Promise<PaymentNetworkStatus>;
type PendingEntry = Omit<NewJournalEntry, 'paymentKey' | 'demo'>;

interface PendingSettlement {
  paymentKey: string;
  paymentHash: string;
  startedAt: number;
  entry: PendingEntry;
}

export interface TrackedPayment {
  paymentHash: string;
  walletKey: string;
  check: CheckPayment;
  entry: PendingEntry;
}

const tracked = new Set<string>();
let pendingWrite: Promise<unknown> = Promise.resolve();

function pendingPath(): string {
  return `${FileSystem.documentDirectory ?? ''}${PENDING_FILE}`;
}

function isPendingEntry(value: unknown): value is PendingSettlement {
  if (typeof value !== 'object' || value === null) return false;
  const pending = value as Record<string, unknown>;
  const entry = pending.entry as Record<string, unknown> | null | undefined;
  return (
    typeof pending.paymentKey === 'string' &&
    pending.paymentKey.length > 0 &&
    typeof pending.paymentHash === 'string' &&
    pending.paymentHash.length > 0 &&
    typeof pending.startedAt === 'number' &&
    Number.isFinite(pending.startedAt) &&
    pending.startedAt > 0 &&
    typeof entry === 'object' &&
    entry !== null &&
    (entry.direction === 'sent' || entry.direction === 'received') &&
    typeof entry.amountUsdm === 'number' &&
    Number.isFinite(entry.amountUsdm) &&
    (entry.counterparty === null || typeof entry.counterparty === 'string') &&
    (entry.channel === 'remote' || entry.channel === 'in-person')
  );
}

async function readPending(): Promise<PendingSettlement[]> {
  const path = pendingPath();
  try {
    if (!(await FileSystem.getInfoAsync(path)).exists) return [];
    const parsed: unknown = JSON.parse(await FileSystem.readAsStringAsync(path));
    if (!Array.isArray(parsed)) {
      throw new Error('pending settlements are not an array');
    }
    // Drop malformed rows instead of feeding NaN into the poll timeout.
    return parsed.filter(isPendingEntry);
  } catch {
    // Keep a damaged file for diagnosis; overwriting it loses every pending
    // settlement with no trace.
    try {
      await FileSystem.moveAsync({ from: path, to: `${path}.corrupt` });
      console.warn('[metevo][settlement] corrupt-file-rotated');
    } catch {
      // Nothing was on disk: a first run, not corruption.
    }
    return [];
  }
}

function updatePending(change: (current: PendingSettlement[]) => PendingSettlement[]): Promise<void> {
  const next = pendingWrite.then(async () => {
    const path = pendingPath();
    try {
      await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(change(await readPending())));
      // Rename is atomic: a crash leaves either the old or the new file.
      await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
    } catch (cause) {
      console.warn('[metevo][settlement] write failed:', cause instanceof Error ? cause.name : 'unknown');
    }
  });
  pendingWrite = next;
  return next;
}

function watch(pending: PendingSettlement, check: CheckPayment): Promise<void> {
  if (tracked.has(pending.paymentKey)) return Promise.resolve();
  tracked.add(pending.paymentKey);
  const remaining = Math.max(
    0,
    pending.startedAt + INVOICE_LIFETIME_MS - Date.now(),
  );
  return watchPaymentToTerminal({
    check: () => check(pending.paymentHash).catch(() => 'pending' as const),
    intervalMs: POLL_INTERVAL_MS,
    timeoutMs: remaining,
  })
    .then(async ({ status }) => {
      if (status === 'settled') {
        await recordSettledPayment({
          ...pending.entry,
          paymentKey: pending.paymentKey,
          demo: ENV.EXPO_PUBLIC_WALLET_MODE === 'mock',
        });
      }
      await updatePending((current) => current.filter((item) => item.paymentKey !== pending.paymentKey));
    })
    .finally(() => {
      tracked.delete(pending.paymentKey);
    });
}

/**
 * Writes the history entry when a payment settles, whether or not the card
 * that started it is still open. The payment is saved on disk first, so a
 * closed app finishes the entry at its next start (resumePendingSettlements).
 */
export async function recordWhenSettled(payment: TrackedPayment): Promise<void> {
  await (await startSettlementTracking(payment)).settled;
}

/** Resolves once the payment is saved on disk; `settled` ends with the watch.
 * Call it before sending, so a crash right after cannot lose the entry. */
export async function startSettlementTracking({
  paymentHash,
  walletKey,
  check,
  entry,
}: TrackedPayment): Promise<{ settled: Promise<void> }> {
  const paymentKey = `${ENV.EXPO_PUBLIC_WALLET_MODE}:${walletKey}:${entry.direction}:${paymentHash.toLowerCase()}`;
  if (tracked.has(paymentKey)) return { settled: Promise.resolve() };
  const pending: PendingSettlement = { paymentKey, paymentHash, startedAt: Date.now(), entry };
  await updatePending((current) =>
    current.some((item) => item.paymentKey === paymentKey) ? current : [...current, pending],
  );
  return { settled: watch(pending, check) };
}

/** Picks up the payments a previous run saved but did not see settle. */
export async function resumePendingSettlements(check: CheckPayment): Promise<void> {
  await pendingWrite;
  await Promise.all((await readPending()).map((pending) => watch(pending, check)));
}
