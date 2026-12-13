import type { NostrEvent } from 'nostr-tools/core';
import type { MetevoInvoiceInboxEntry } from '../lsp-api';

export type { NostrEvent };

/** 64-hex ids and x-only Nostr pubkeys share this shape. */
export const HEX64_PATTERN = /^[0-9a-f]{64}$/;

export interface InvoiceRequestMessage {
  type: 'request';
  requestId: string;
  amountUsd: number;
  assetId: string | null;
  /** The payer's Lightning node, so the payee can match the contact. */
  senderNodePubkey: string | null;
  /** Unix milliseconds. */
  expiresAt: number;
}

export interface InvoiceAnswerMessage {
  type: 'answer';
  requestId: string;
  status: 'delivered' | 'declined';
  invoice: string | null;
  paymentHash: string | null;
}

export interface InvoiceReceiptMessage {
  type: 'receipt';
  requestId: string;
  status: 'paid' | 'declined' | 'expired';
  paymentHash: string | null;
  preimage: string | null;
}

export type InvoiceMessage = InvoiceRequestMessage | InvoiceAnswerMessage | InvoiceReceiptMessage;

export interface ReceivedInvoiceMessage {
  message: InvoiceMessage;
  senderNostrPubkey: string;
  rumorId: string;
  /** Unix seconds, from the rumor. */
  createdAt: number;
}

/** NIP-17 transport: kind 14 rumor, kind 13 seal, kind 1059 gift wrap. */
export interface GiftWrapCodec {
  /** One wrap for the recipient and one self-copy for the sender. */
  wrap(params: {
    senderSecretKey: Uint8Array;
    recipientNostrPubkey: string;
    message: InvoiceMessage;
    relayHint?: string;
  }): { toRecipient: NostrEvent; toSelf: NostrEvent };
  /** Null for anything that is not a valid METEVO invoice message. */
  unwrap(event: NostrEvent, ownSecretKey: Uint8Array): ReceivedInvoiceMessage | null;
}

export interface NostrIdentity {
  secretKey: Uint8Array;
  publicKey: string;
}

export interface PublishResult {
  accepted: string[];
  failed: string[];
}

export interface NostrRelayPool {
  /** Resolves once at least one relay accepted, or every relay failed. */
  publish(event: NostrEvent, relays: string[]): Promise<PublishResult>;
  /** Live kind-1059 events addressed to `publicKey`; returns the unsubscribe. */
  subscribeGiftWraps(params: {
    publicKey: string;
    relays: string[];
    sinceSeconds: number;
    onEvent: (event: NostrEvent) => void;
    /** Called when the subscription ended on its own (every relay closed it). */
    onClose?: (reasons: string[]) => void;
  }): () => void;
  close(): void;
}

export type InvoiceRequestRole = 'outgoing' | 'incoming';

/** requested -> answered -> paying -> paid; any open state may end declined, expired or failed. */
export type InvoiceRequestState =
  | 'requested'
  | 'answered'
  | 'paying'
  | 'paid'
  | 'declined'
  | 'expired'
  | 'failed';

export interface InvoiceRequestRecord {
  requestId: string;
  role: InvoiceRequestRole;
  state: InvoiceRequestState;
  counterpartNostrPubkey: string;
  counterpartNodePubkey: string | null;
  amountUsd: number;
  assetId: string | null;
  expiresAt: number;
  invoice: string | null;
  paymentHash: string | null;
  updatedAt: number;
}

export interface InvoiceRequestStore {
  get(requestId: string): Promise<InvoiceRequestRecord | null>;
  list(): Promise<InvoiceRequestRecord[]>;
  /** Persists before any network send; throws on an illegal state change. */
  save(record: InvoiceRequestRecord): Promise<void>;
  transition(
    requestId: string,
    next: InvoiceRequestState,
    patch?: Partial<Pick<InvoiceRequestRecord, 'invoice' | 'paymentHash'>>,
  ): Promise<InvoiceRequestRecord>;
  /** True the first time a rumor id is seen, false for duplicates. */
  markRumorSeen(rumorId: string): Promise<boolean>;
}

/** Recipient side of the relay seam, implemented by the LSP and by Nostr. */
export interface InvoiceInbox {
  list(nodePubkey: string): Promise<MetevoInvoiceInboxEntry[]>;
  /** False once the request expired or the payer gave up; checked before the node creates an invoice. */
  isRequestOpen(requestId: string, expiresAt: number): Promise<boolean>;
  answer(params: {
    requestId: string;
    recipientPubkey: string;
    invoice: string | null;
    paymentHash: string | null;
    declined: boolean;
  }): Promise<void>;
}
