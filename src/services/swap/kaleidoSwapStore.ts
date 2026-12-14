import * as FileSystem from 'expo-file-system/legacy';

import type { KaleidoQuote, KaleidoSwapInit } from './kaleidoMaker';

export type KaleidoSwapStage =
  | 'entry'
  | 'quoting'
  | 'review'
  | 'authorizing'
  | 'executing'
  | 'pending'
  | 'completed'
  | 'failed';

export interface KaleidoSwapRecord {
  version: 1;
  stage: KaleidoSwapStage;
  quote: KaleidoQuote | null;
  init: KaleidoSwapInit | null;
  note: string | null;
  updatedAt: number;
}

export interface KaleidoSwapStore {
  load(): Promise<KaleidoSwapRecord | null>;
  save(record: KaleidoSwapRecord): Promise<void>;
}

const FILE = 'kaleido-swap.json';
const STAGES: ReadonlySet<string> = new Set<KaleidoSwapStage>([
  'entry',
  'quoting',
  'review',
  'authorizing',
  'executing',
  'pending',
  'completed',
  'failed',
]);

function isQuote(value: unknown): value is KaleidoQuote {
  if (typeof value !== 'object' || value === null) return false;
  const q = value as Record<string, unknown>;
  return (
    typeof q.rfqId === 'string' &&
    q.rfqId.length > 0 &&
    typeof q.assetId === 'string' &&
    q.assetId.length > 0 &&
    typeof q.sats === 'number' &&
    Number.isSafeInteger(q.sats) &&
    q.sats > 0 &&
    typeof q.paySats === 'number' &&
    Number.isSafeInteger(q.paySats) &&
    q.paySats >= q.sats &&
    typeof q.assetAmount === 'number' &&
    Number.isSafeInteger(q.assetAmount) &&
    q.assetAmount > 0 &&
    (q.feeAssetAmount === null || (typeof q.feeAssetAmount === 'number' && Number.isSafeInteger(q.feeAssetAmount))) &&
    typeof q.expiresAt === 'number' &&
    Number.isFinite(q.expiresAt)
  );
}

function isInit(value: unknown): value is KaleidoSwapInit {
  if (typeof value !== 'object' || value === null) return false;
  const i = value as Record<string, unknown>;
  return (
    typeof i.swapstring === 'string' &&
    i.swapstring.length > 0 &&
    typeof i.paymentHash === 'string' &&
    i.paymentHash.length > 0
  );
}

function isRecord(value: unknown): value is KaleidoSwapRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.stage === 'string' &&
    STAGES.has(record.stage) &&
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt) &&
    (record.quote === null || isQuote(record.quote)) &&
    (record.init === null || isInit(record.init)) &&
    (record.note === null || typeof record.note === 'string')
  );
}

/** Durable enough to resume after a kill: atomic replace, no secrets.
 * Fails closed on a corrupt file so an in-flight swap is never silently erased. */
export function createKaleidoSwapStore(): KaleidoSwapStore {
  return {
    async load() {
      const path = `${FileSystem.documentDirectory ?? ''}${FILE}`;
      if (!(await FileSystem.getInfoAsync(path)).exists) return null;
      const raw = await FileSystem.readAsStringAsync(path);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('saved swap record is corrupt');
      }
      if (!isRecord(parsed)) {
        throw new Error('saved swap record is invalid');
      }
      return parsed;
    },
    async save(record) {
      const path = `${FileSystem.documentDirectory ?? ''}${FILE}`;
      await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(record));
      await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
    },
  };
}
