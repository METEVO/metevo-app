import { isRequestOpenAt } from '../../../utils/invoiceRequestLifetime';
import type { InvoiceService } from './invoiceService';
import type { InvoiceRequestRecord } from './types';

/** What the payer's card reopens in after the app was killed mid-payment. */
export type ResumeKind = 'review' | 'waiting' | 'check-status';

export interface OutgoingResume {
  kind: ResumeKind;
  requestId: string;
  /** Contact name, or a shortened node pubkey when the contact is gone. */
  recipient: string;
  recipientNodePubkey: string;
  amountUsd: number;
  expiresAt: number;
  invoice: string | null;
  paymentHash: string | null;
}

/** The home shell hands this to the send-payment card instead of a voice intent. */
export interface ResumePayload {
  resumeOutgoing: OutgoingResume;
}

const RESUME_KINDS: readonly ResumeKind[] = ['review', 'waiting', 'check-status'];

function resumeKindOf(record: InvoiceRequestRecord, now: number): ResumeKind | null {
  switch (record.state) {
    case 'requested':
      return isRequestOpenAt(record.expiresAt, now) ? 'waiting' : null;
    case 'answered':
      return record.invoice !== null && isRequestOpenAt(record.expiresAt, now) ? 'review' : null;
    case 'paying':
      // Money may already have left: the node, not the clock, decides the outcome.
      return record.invoice !== null ? 'check-status' : null;
    default:
      return null;
  }
}

function matchesActiveAsset(record: InvoiceRequestRecord, activeAssetId: string | null): boolean {
  return record.assetId === null || record.assetId === activeAssetId;
}

/** The newest outgoing record the payer can still act on, or null. */
export function selectResumableRecord(
  records: readonly InvoiceRequestRecord[],
  now: number,
  activeAssetId: string | null,
): { kind: ResumeKind; record: InvoiceRequestRecord } | null {
  const newestFirst = [...records].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const record of newestFirst) {
    if (record.role !== 'outgoing' || record.counterpartNodePubkey === null) {
      continue;
    }
    if (!matchesActiveAsset(record, activeAssetId)) {
      continue;
    }
    const kind = resumeKindOf(record, now);
    if (kind !== null) {
      return { kind, record };
    }
  }
  return null;
}

/** Open outgoing records whose answer window has closed. */
export function selectRecordsToExpire(
  records: readonly InvoiceRequestRecord[],
  now: number,
): InvoiceRequestRecord[] {
  return records.filter(
    (record) =>
      record.role === 'outgoing' &&
      (record.state === 'requested' || record.state === 'answered') &&
      !isRequestOpenAt(record.expiresAt, now),
  );
}

function shortenPubkey(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…`;
}

export interface ResumeDeps {
  service: Pick<InvoiceService, 'listOutgoing' | 'expireRequest'>;
  findContactNameByNodePubkey: (nodePubkey: string) => Promise<string | null>;
  now: () => number;
  activeAssetId: string | null;
}

/**
 * Expires what ran out while the app was closed (the payee is told), then
 * picks the one record to reopen. Never throws: a failure means no resume.
 */
export async function prepareOutgoingResume(deps: ResumeDeps): Promise<ResumePayload | null> {
  try {
    const records = await deps.service.listOutgoing();
    const now = deps.now();
    await Promise.all(
      selectRecordsToExpire(records, now).map((record) => deps.service.expireRequest(record.requestId)),
    );
    const selected = selectResumableRecord(records, now, deps.activeAssetId);
    if (selected === null || selected.record.counterpartNodePubkey === null) {
      return null;
    }
    const { record, kind } = selected;
    const nodePubkey = record.counterpartNodePubkey as string;
    const name = await deps.findContactNameByNodePubkey(nodePubkey).catch(() => null);
    return {
      resumeOutgoing: {
        kind,
        requestId: record.requestId,
        recipient: name ?? shortenPubkey(nodePubkey),
        recipientNodePubkey: nodePubkey,
        amountUsd: record.amountUsd,
        expiresAt: record.expiresAt,
        invoice: record.invoice,
        paymentHash: record.paymentHash,
      },
    };
  } catch {
    return null;
  }
}

export function parseResumePayload(raw: unknown): OutgoingResume | null {
  const candidate = (raw as Partial<ResumePayload> | null)?.resumeOutgoing;
  if (
    candidate === undefined ||
    candidate === null ||
    !RESUME_KINDS.includes(candidate.kind) ||
    typeof candidate.requestId !== 'string' ||
    typeof candidate.recipient !== 'string' ||
    typeof candidate.recipientNodePubkey !== 'string' ||
    typeof candidate.amountUsd !== 'number' ||
    typeof candidate.expiresAt !== 'number'
  ) {
    return null;
  }
  return candidate;
}
