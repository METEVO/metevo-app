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

function isRecord(value: unknown): value is KaleidoSwapRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.stage === 'string' &&
    typeof record.updatedAt === 'number' &&
    (record.quote === null || typeof record.quote === 'object') &&
    (record.init === null || typeof record.init === 'object') &&
    (record.note === null || typeof record.note === 'string')
  );
}

/** Durable enough to resume after a kill: atomic replace, no secrets. */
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
        return null;
      }
      return isRecord(parsed) ? parsed : null;
    },
    async save(record) {
      const path = `${FileSystem.documentDirectory ?? ''}${FILE}`;
      await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(record));
      await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
    },
  };
}
