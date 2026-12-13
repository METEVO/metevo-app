import { ENV } from '../../../config/env';
import { ASSET } from '../../../config/asset';
import type { MetevoInvoiceInboxEntry, MetevoInvoiceRelayResponse } from '../lsp-api';
import type { StoredContact } from '../contacts';
import type { InvoiceRelay } from '../invoiceRelay';
import { isRequestOpenAt } from '../../../utils/invoiceRequestLifetime';
import { isExpired } from './invoiceProtocol';
import type { NostrOutbox } from './relays';
import type {
  GiftWrapCodec,
  InvoiceInbox,
  InvoiceMessage,
  InvoiceRequestRecord,
  InvoiceRequestStore,
  NostrIdentity,
  NostrRelayPool,
  ReceivedInvoiceMessage,
} from './types';

/** The payer stops waiting after 90 s; the request must not outlive that wait on the payee's phone. */
export const INVOICE_REQUEST_TTL_MS = 100_000;
export const MAX_PUBLISH_RELAYS = 5;
/** Mirrors MAX_CONTACT_RELAYS in contacts.ts, which this module avoids importing eagerly. */
const MAX_OWN_CONTACT_RELAYS = 3;
/** How far back the live subscription looks, so a request sent while the app was closed still arrives. */
const SUBSCRIBE_LOOKBACK_SECONDS = 24 * 3600;
export const RESUBSCRIBE_BACKOFF_MS = [5_000, 15_000, 30_000];
export const REFRESH_MIN_AGE_MS = 60_000;

export const NO_NOSTR_CONTACT_MESSAGE =
  'This contact was shared before Nostr. Ask them to share their contact again.';

export interface InvoiceServiceDeps {
  /** Runs before any key generation (polyfills crypto.getRandomValues). */
  prepare: () => void;
  loadIdentity: () => Promise<NostrIdentity>;
  pool: NostrRelayPool;
  store: InvoiceRequestStore;
  codec: GiftWrapCodec;
  outbox: NostrOutbox;
  /** Relays this device listens on and publishes self-copies to. */
  relays: string[];
  now: () => number;
  newRequestId: () => string;
  findContactByNostrPubkey: (nostrPubkey: string) => Promise<StoredContact | null>;
  findContactByNodePubkey: (nodePubkey: string) => Promise<StoredContact | null>;
}

export interface InvoiceService {
  start(): Promise<void>;
  ownContactFields(): Promise<{ nostrPubkey: string; relays: string[] }>;
  requestInvoice(params: {
    recipientNodePubkey: string;
    senderNodePubkey: string | null;
    assetId: string | null;
    amountUsd: number;
  }): Promise<{ requestId: string; expiresAt: number }>;
  pollResponse(requestId: string): Promise<MetevoInvoiceRelayResponse>;
  listInbox(): Promise<MetevoInvoiceInboxEntry[]>;
  /** Payee: the request is still waiting for an answer and has time left. */
  isRequestOpen(requestId: string): Promise<boolean>;
  /** Payer: stops waiting (requested -> expired/declined) and tells the payee. Never throws. */
  abandonRequest(requestId: string, reason: 'expired' | 'declined'): Promise<void>;
  answer(params: {
    requestId: string;
    invoice: string | null;
    paymentHash: string | null;
    declined: boolean;
  }): Promise<void>;
  /** Payer: every outgoing record, newest first, for resuming after a restart. */
  listOutgoing(): Promise<InvoiceRequestRecord[]>;
  /** Payer: requested|answered -> expired after the window closed, then tells the payee. Never throws. */
  expireRequest(requestId: string): Promise<void>;
  /** Payer: answered -> paying, just before the payment is submitted. */
  markPaying(requestId: string): Promise<void>;
  /** Payer: paying -> paid, then tells the payee. Never throws. */
  markPaidAndSendReceipt(requestId: string, paymentHash: string | null): Promise<void>;
  /** Payer: paying -> failed. Never throws. */
  markFailed(requestId: string): Promise<void>;
  /** Reopens the subscription when the last (re)subscription is older than REFRESH_MIN_AGE_MS. */
  refresh(): void;
  stop(): void;
}

function mergeRelays(...lists: string[][]): string[] {
  return [...new Set(lists.flat())].slice(0, MAX_PUBLISH_RELAYS);
}

function log(message: string): void {
  console.log(`[metevo] nostr invoice: ${message}`);
}

export function createInvoiceService(deps: InvoiceServiceDeps): InvoiceService {
  let started: Promise<NostrIdentity> | null = null;
  let unsubscribe: (() => void) | null = null;
  let subscribedAt = 0;
  let subscriptionGeneration = 0;
  let closedAttempts = 0;
  let resubscribeTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSubscription: { identity: NostrIdentity; sinceSeconds: number } | null = null;

  async function publishMessage(
    identity: NostrIdentity,
    recipientNostrPubkey: string,
    recipientRelays: string[],
    message: InvoiceMessage,
  ): Promise<void> {
    const { toRecipient, toSelf } = deps.codec.wrap({
      senderSecretKey: identity.secretKey,
      recipientNostrPubkey,
      message,
    });
    const targets: Array<[typeof toRecipient, string[]]> = [
      [toRecipient, mergeRelays(recipientRelays, deps.relays)],
      [toSelf, mergeRelays(deps.relays)],
    ];
    await Promise.all(
      targets.map(async ([event, relays]) => {
        const result = await deps.pool.publish(event, relays).catch(() => null);
        if (result === null || result.accepted.length === 0) {
          await deps.outbox.enqueue(event, relays).catch(() => undefined);
        }
      }),
    );
  }

  async function relaysFor(nostrPubkey: string): Promise<string[]> {
    return (await deps.findContactByNostrPubkey(nostrPubkey))?.relays ?? [];
  }

  async function applyRequest(received: ReceivedInvoiceMessage, own: NostrIdentity): Promise<void> {
    const { message, senderNostrPubkey } = received;
    if (message.type !== 'request') {
      return;
    }
    if (senderNostrPubkey === own.publicKey) {
      log('gift wrap ignored: sent by this device');
      return;
    }
    if (isExpired(message, deps.now())) {
      log('gift wrap ignored: expired');
      return;
    }
    if ((await deps.findContactByNostrPubkey(senderNostrPubkey)) === null) {
      log(`gift wrap ignored: not a contact (${senderNostrPubkey.slice(0, 8)})`);
      return;
    }
    if ((await deps.store.get(message.requestId)) !== null || !(await deps.store.markRumorSeen(received.rumorId))) {
      log('gift wrap ignored: duplicate');
      return;
    }
    await deps.store.save({
      requestId: message.requestId,
      role: 'incoming',
      state: 'requested',
      counterpartNostrPubkey: senderNostrPubkey,
      counterpartNodePubkey: message.senderNodePubkey,
      amountUsd: message.amountUsd,
      assetId: message.assetId,
      expiresAt: message.expiresAt,
      invoice: null,
      paymentHash: null,
      updatedAt: deps.now(),
    });
  }

  async function applyAnswer(received: ReceivedInvoiceMessage, own: NostrIdentity): Promise<void> {
    const { message, senderNostrPubkey } = received;
    if (message.type !== 'answer') {
      return;
    }
    const record = await deps.store.get(message.requestId);
    if (record === null) {
      return;
    }
    if (senderNostrPubkey === own.publicKey) {
      // Self-copy of an answer this device sent: only repairs an incoming record.
      if (record.role === 'incoming' && record.state === 'requested' && (await deps.store.markRumorSeen(received.rumorId))) {
        await moveByAnswer(record, message);
      }
      return;
    }
    if (
      record.role !== 'outgoing' ||
      record.counterpartNostrPubkey !== senderNostrPubkey ||
      record.state !== 'requested' ||
      record.expiresAt <= deps.now()
    ) {
      return;
    }
    if (message.status === 'delivered' && (message.invoice === null || message.invoice === '')) {
      return;
    }
    if (!(await deps.store.markRumorSeen(received.rumorId))) {
      return;
    }
    await moveByAnswer(record, message);
  }

  async function moveByAnswer(
    record: InvoiceRequestRecord,
    message: Extract<InvoiceMessage, { type: 'answer' }>,
  ): Promise<void> {
    if (message.status === 'declined') {
      await deps.store.transition(record.requestId, 'declined');
      return;
    }
    await deps.store.transition(record.requestId, 'answered', {
      invoice: message.invoice,
      paymentHash: message.paymentHash,
    });
  }

  async function applyReceipt(received: ReceivedInvoiceMessage, own: NostrIdentity): Promise<void> {
    const { message, senderNostrPubkey } = received;
    if (message.type !== 'receipt' || senderNostrPubkey === own.publicKey) {
      return;
    }
    const record = await deps.store.get(message.requestId);
    if (
      record === null ||
      record.role !== 'incoming' ||
      record.counterpartNostrPubkey !== senderNostrPubkey
    ) {
      return;
    }
    if (
      message.paymentHash !== null &&
      record.paymentHash !== null &&
      message.paymentHash !== record.paymentHash
    ) {
      return;
    }
    if (message.status === 'paid' && record.state !== 'answered' && record.state !== 'paying') {
      return;
    }
    if (message.status !== 'paid' && record.state !== 'requested' && record.state !== 'answered') {
      return;
    }
    if (!(await deps.store.markRumorSeen(received.rumorId))) {
      return;
    }
    if (message.status === 'paid') {
      await deps.store.transition(record.requestId, 'paying');
      await deps.store.transition(record.requestId, 'paid');
    } else {
      await deps.store.transition(record.requestId, message.status === 'declined' ? 'declined' : 'expired');
    }
  }

  async function handleEvent(event: Parameters<GiftWrapCodec['unwrap']>[0], own: NostrIdentity): Promise<void> {
    const received = deps.codec.unwrap(event, own.secretKey);
    if (received === null) {
      log('gift wrap ignored: unreadable or not for us');
      return;
    }
    log(`gift wrap received (${received.message.type})`);
    await applyRequest(received, own);
    await applyAnswer(received, own);
    await applyReceipt(received, own);
  }

  function subscribe(): void {
    if (activeSubscription === null) {
      return;
    }
    const { identity, sinceSeconds } = activeSubscription;
    const generation = ++subscriptionGeneration;
    subscribedAt = deps.now();
    unsubscribe = deps.pool.subscribeGiftWraps({
      publicKey: identity.publicKey,
      relays: deps.relays,
      sinceSeconds,
      onEvent: (event) => {
        closedAttempts = 0;
        handleEvent(event, identity).catch(() => log('could not process an incoming event'));
      },
      onClose: (reasons) => {
        if (generation === subscriptionGeneration) {
          log(`subscription closed: ${reasons.join(', ')}`);
          scheduleResubscribe();
        }
      },
    });
    log(`subscribed to ${deps.relays.length} relays`);
  }

  function closeSubscription(): void {
    subscriptionGeneration += 1;
    unsubscribe?.();
    unsubscribe = null;
    if (resubscribeTimer !== null) {
      clearTimeout(resubscribeTimer);
      resubscribeTimer = null;
    }
  }

  function scheduleResubscribe(): void {
    const delay = RESUBSCRIBE_BACKOFF_MS[Math.min(closedAttempts, RESUBSCRIBE_BACKOFF_MS.length - 1)];
    closedAttempts += 1;
    resubscribeTimer = setTimeout(() => {
      resubscribeTimer = null;
      subscribe();
    }, delay);
  }

  function ensureStarted(): Promise<NostrIdentity> {
    started ??= (async () => {
      deps.prepare();
      const identity = await deps.loadIdentity();
      activeSubscription = {
        identity,
        sinceSeconds: Math.floor(deps.now() / 1000) - SUBSCRIBE_LOOKBACK_SECONDS,
      };
      subscribe();
      await deps.outbox.flush().catch(() => undefined);
      return identity;
    })().catch((cause) => {
      started = null;
      throw cause;
    });
    return started;
  }

  async function requireRecord(
    requestId: string,
    role: InvoiceRequestRecord['role'],
  ): Promise<InvoiceRequestRecord> {
    const record = await deps.store.get(requestId);
    if (record === null || record.role !== role) {
      throw new Error('unknown invoice request');
    }
    return record;
  }

  return {
    start: async () => {
      await ensureStarted();
    },

    async ownContactFields() {
      const identity = await ensureStarted();
      return { nostrPubkey: identity.publicKey, relays: deps.relays.slice(0, MAX_OWN_CONTACT_RELAYS) };
    },

    async requestInvoice(params) {
      const identity = await ensureStarted();
      const contact = await deps.findContactByNodePubkey(params.recipientNodePubkey);
      if (contact === null || contact.nostrPubkey === undefined) {
        throw new Error(NO_NOSTR_CONTACT_MESSAGE);
      }
      const requestId = deps.newRequestId();
      const expiresAt = deps.now() + INVOICE_REQUEST_TTL_MS;
      await deps.store.save({
        requestId,
        role: 'outgoing',
        state: 'requested',
        counterpartNostrPubkey: contact.nostrPubkey,
        counterpartNodePubkey: contact.nodePubkey,
        amountUsd: params.amountUsd,
        assetId: params.assetId,
        expiresAt,
        invoice: null,
        paymentHash: null,
        updatedAt: deps.now(),
      });
      await publishMessage(identity, contact.nostrPubkey, contact.relays ?? [], {
        type: 'request',
        requestId,
        amountUsd: params.amountUsd,
        assetId: params.assetId,
        senderNodePubkey: params.senderNodePubkey,
        expiresAt,
      });
      return { requestId, expiresAt };
    },

    async pollResponse(requestId) {
      await ensureStarted();
      const record = await requireRecord(requestId, 'outgoing');
      switch (record.state) {
        case 'requested':
          if (record.expiresAt <= deps.now()) {
            await deps.store.transition(requestId, 'expired').catch(() => undefined);
            return { status: 'expired' };
          }
          return { status: 'pending' };
        case 'answered':
        case 'paying':
        case 'paid':
          if (record.invoice === null) {
            return { status: 'expired' };
          }
          return { status: 'delivered', invoice: record.invoice, paymentHash: record.paymentHash };
        case 'declined':
          return { status: 'declined' };
        default:
          return { status: 'expired' };
      }
    },

    async listInbox() {
      await ensureStarted();
      const now = deps.now();
      return (await deps.store.list())
        .filter((r) => r.role === 'incoming' && r.state === 'requested' && r.expiresAt > now)
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .map((r) => ({
          requestId: r.requestId,
          senderPubkey: r.counterpartNodePubkey,
          amountUsd: r.amountUsd,
          assetId: r.assetId,
          expiresAt: r.expiresAt,
        }));
    },

    async isRequestOpen(requestId) {
      await ensureStarted();
      const record = await deps.store.get(requestId);
      return (
        record !== null &&
        record.role === 'incoming' &&
        record.state === 'requested' &&
        isRequestOpenAt(record.expiresAt, deps.now())
      );
    },

    async abandonRequest(requestId, reason) {
      try {
        const identity = await ensureStarted();
        const record = await requireRecord(requestId, 'outgoing');
        if (record.state !== 'requested') {
          return;
        }
        await deps.store.transition(requestId, reason);
        await publishMessage(
          identity,
          record.counterpartNostrPubkey,
          await relaysFor(record.counterpartNostrPubkey),
          { type: 'receipt', requestId, status: reason, paymentHash: null, preimage: null },
        );
      } catch {
        log('abandon notice not sent');
      }
    },

    async listOutgoing() {
      return (await deps.store.list()).filter((record) => record.role === 'outgoing');
    },

    async expireRequest(requestId) {
      try {
        const identity = await ensureStarted();
        const record = await requireRecord(requestId, 'outgoing');
        if (record.state !== 'requested' && record.state !== 'answered') {
          return;
        }
        await deps.store.transition(requestId, 'expired');
        await publishMessage(
          identity,
          record.counterpartNostrPubkey,
          await relaysFor(record.counterpartNostrPubkey),
          { type: 'receipt', requestId, status: 'expired', paymentHash: null, preimage: null },
        );
      } catch {
        log('expiry notice not sent');
      }
    },

    async answer(params) {
      const identity = await ensureStarted();
      const record = await requireRecord(params.requestId, 'incoming');
      if (record.state !== 'requested') {
        throw new Error('this request was already answered');
      }
      if (record.expiresAt <= deps.now()) {
        throw new Error('this request has expired');
      }
      if (
        record.assetId !== null &&
        ASSET.assetId !== null &&
        record.assetId !== ASSET.assetId
      ) {
        throw new Error('this request is for a different asset');
      }
      if (!params.declined && (params.invoice === null || params.invoice === '')) {
        throw new Error('an invoice is required to accept a request');
      }
      await deps.store.transition(
        params.requestId,
        params.declined ? 'declined' : 'answered',
        params.declined ? {} : { invoice: params.invoice, paymentHash: params.paymentHash },
      );
      await publishMessage(
        identity,
        record.counterpartNostrPubkey,
        await relaysFor(record.counterpartNostrPubkey),
        params.declined
          ? { type: 'answer', requestId: params.requestId, status: 'declined', invoice: null, paymentHash: null }
          : {
              type: 'answer',
              requestId: params.requestId,
              status: 'delivered',
              invoice: params.invoice,
              paymentHash: params.paymentHash,
            },
      );
    },

    async markPaying(requestId) {
      await deps.store.transition(requestId, 'paying');
    },

    async markPaidAndSendReceipt(requestId, paymentHash) {
      try {
        const identity = await ensureStarted();
        const record = await deps.store.transition(requestId, 'paid', paymentHash === null ? {} : { paymentHash });
        await publishMessage(
          identity,
          record.counterpartNostrPubkey,
          await relaysFor(record.counterpartNostrPubkey),
          { type: 'receipt', requestId, status: 'paid', paymentHash: record.paymentHash, preimage: null },
        );
      } catch {
        log('receipt not sent');
      }
    },

    async markFailed(requestId) {
      await deps.store.transition(requestId, 'failed').catch(() => undefined);
    },

    refresh() {
      if (activeSubscription === null || deps.now() - subscribedAt < REFRESH_MIN_AGE_MS) {
        return;
      }
      closeSubscription();
      subscribe();
    },

    stop() {
      closeSubscription();
      activeSubscription = null;
      closedAttempts = 0;
      started = null;
    },
  };
}

let singleton: InvoiceService | null = null;

/** Lazily built from the app environment; the first call starts nothing until a method needs the network. */
export function getInvoiceService(): InvoiceService {
  // Required lazily: the Nostr stack (secure store, file system, crypto) loads only when the transport is used.
  singleton ??= (() => {
    const { bytesToHex } = require('nostr-tools/utils') as typeof import('nostr-tools/utils');
    const { generateSecretKey } = require('nostr-tools/pure') as typeof import('nostr-tools/pure');
    const identity = require('./identity') as typeof import('./identity');
    const relays = require('./relays') as typeof import('./relays');
    const contacts = require('../contacts') as typeof import('../contacts');
    const pool = relays.createNostrRelayPool();
    return createInvoiceService({
      prepare: identity.ensureCryptoRandom,
      loadIdentity: identity.loadOrCreateNostrIdentity,
      pool,
      store: (require('./store') as typeof import('./store')).createInvoiceRequestStore(),
      codec: (require('./giftWrap') as typeof import('./giftWrap')).createGiftWrapCodec(),
      outbox: relays.createNostrOutbox(pool),
      relays: [...ENV.EXPO_PUBLIC_NOSTR_RELAYS],
      now: () => Date.now(),
      newRequestId: () => bytesToHex(generateSecretKey()),
      findContactByNostrPubkey: contacts.findContactByNostrPubkey,
      findContactByNodePubkey: contacts.findContactByPubkey,
    });
  })();
  return singleton;
}

export function isNostrTransport(): boolean {
  return ENV.EXPO_PUBLIC_INVOICE_TRANSPORT === 'nostr' && ENV.EXPO_PUBLIC_WALLET_MODE !== 'mock';
}

/** Payer side of the relay seam over Nostr. */
export function createNostrInvoiceRelay(service: InvoiceService = getInvoiceService()): InvoiceRelay {
  return {
    requestInvoice: (params) =>
      service.requestInvoice({
        recipientNodePubkey: params.recipientPubkey,
        senderNodePubkey: params.senderPubkey,
        assetId: params.assetId,
        amountUsd: params.amountUsd,
      }),
    pollResponse: (requestId) => service.pollResponse(requestId),
    abandonRequest: (requestId, reason) => service.abandonRequest(requestId, reason),
  };
}

/** Payee side of the relay seam over Nostr. */
export function createNostrInvoiceInbox(service: InvoiceService = getInvoiceService()): InvoiceInbox {
  return {
    list: () => service.listInbox(),
    isRequestOpen: (requestId) => service.isRequestOpen(requestId),
    answer: (params) =>
      service.answer({
        requestId: params.requestId,
        invoice: params.invoice,
        paymentHash: params.paymentHash,
        declined: params.declined,
      }),
  };
}

/** Provider for the contact QR/link: null unless contacts travel with a Nostr identity. */
export async function getOwnNostrContactFields(): Promise<{ nostrPubkey: string; relays: string[] } | null> {
  return isNostrTransport() ? getInvoiceService().ownContactFields() : null;
}
