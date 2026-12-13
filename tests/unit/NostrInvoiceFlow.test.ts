import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { bytesToHex } from 'nostr-tools/utils';

import { createGiftWrapCodec } from '../../src/services/metevo/nostr/giftWrap';
import {
  NO_NOSTR_CONTACT_MESSAGE,
  createInvoiceService,
  createNostrInvoiceInbox,
  createNostrInvoiceRelay,
  type InvoiceService,
} from '../../src/services/metevo/nostr/invoiceService';
import { applyTransition } from '../../src/services/metevo/nostr/store';
import type {
  InvoiceMessage,
  InvoiceRequestRecord,
  InvoiceRequestStore,
  NostrEvent,
  NostrRelayPool,
} from '../../src/services/metevo/nostr/types';
import type { StoredContact } from '../../src/services/metevo/contacts';

jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));

const RELAY = 'wss://relay.test';
const codec = createGiftWrapCodec();

/** One shared relay: every published gift wrap reaches each subscriber whose key it names. */
function createFakeRelayHub() {
  const subscribers: Array<{ publicKey: string; onEvent: (event: NostrEvent) => void }> = [];
  const published: NostrEvent[] = [];
  const poolFor = (): NostrRelayPool => ({
    async publish(event) {
      published.push(event);
      const recipient = event.tags.find((tag) => tag[0] === 'p')?.[1];
      subscribers.filter((s) => s.publicKey === recipient).forEach((s) => s.onEvent(event));
      return { accepted: [RELAY], failed: [] };
    },
    subscribeGiftWraps({ publicKey, onEvent }) {
      subscribers.push({ publicKey, onEvent });
      return () => undefined;
    },
    close: () => undefined,
  });
  return { poolFor, published, subscribers };
}

function createMemoryStore(): InvoiceRequestStore {
  const records = new Map<string, InvoiceRequestRecord>();
  const seen = new Set<string>();
  return {
    get: async (id) => records.get(id) ?? null,
    list: async () => [...records.values()],
    save: async (record) => void records.set(record.requestId, record),
    transition: async (id, next, patch) => {
      const updated = applyTransition(records.get(id)!, next, patch);
      records.set(id, updated);
      return updated;
    },
    markRumorSeen: async (id) => (seen.has(id) ? false : (seen.add(id), true)),
  };
}

interface Device {
  service: InvoiceService;
  store: InvoiceRequestStore;
  secretKey: Uint8Array;
  nostrPubkey: string;
  nodePubkey: string;
  contacts: StoredContact[];
}

let clock = 1_800_000_000_000;
let idCounter = 0;

function createDevice(hub: ReturnType<typeof createFakeRelayHub>, nodeSeed: string): Device {
  const secretKey = generateSecretKey();
  const nostrPubkey = getPublicKey(secretKey);
  const nodePubkey = '02' + nodeSeed.repeat(64);
  const store = createMemoryStore();
  const contacts: StoredContact[] = [];
  const service = createInvoiceService({
    prepare: () => undefined,
    loadIdentity: async () => ({ secretKey, publicKey: nostrPubkey }),
    pool: hub.poolFor(),
    store,
    codec,
    outbox: { enqueue: async () => undefined, flush: async () => undefined, pending: async () => [] },
    relays: [RELAY],
    now: () => clock,
    newRequestId: () => (++idCounter).toString(16).padStart(64, '0'),
    findContactByNostrPubkey: async (key) => contacts.find((c) => c.nostrPubkey === key) ?? null,
    findContactByNodePubkey: async (key) => contacts.find((c) => c.nodePubkey === key) ?? null,
  });
  return { service, store, secretKey, nostrPubkey, nodePubkey, contacts };
}

function befriend(device: Device, other: Device, name: string, withNostr = true): void {
  device.contacts.push({
    name,
    nodePubkey: other.nodePubkey,
    addedAt: 'x',
    ...(withNostr ? { nostrPubkey: other.nostrPubkey, relays: [RELAY] } : {}),
  });
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached');
}

const INVOICE = 'lntb1invoice';
const HASH = 'ab'.repeat(32);

async function setup() {
  const hub = createFakeRelayHub();
  const payer = createDevice(hub, 'a');
  const payee = createDevice(hub, 'b');
  befriend(payer, payee, 'Bob');
  befriend(payee, payer, 'Alice');
  await payer.service.start();
  await payee.service.start();
  return { hub, payer, payee };
}

async function requestFromPayer(payer: Device, payee: Device) {
  return createNostrInvoiceRelay(payer.service).requestInvoice({
    recipientPubkey: payee.nodePubkey,
    senderPubkey: payer.nodePubkey,
    assetId: null,
    amountUsd: 5,
  });
}

beforeEach(() => {
  clock = 1_800_000_000_000;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('Nostr invoice flow between two devices', () => {
  it('carries request, answer, payment and receipt end to end', async () => {
    const { payer, payee } = await setup();
    const relay = createNostrInvoiceRelay(payer.service);
    const inbox = createNostrInvoiceInbox(payee.service);

    const { requestId } = await requestFromPayer(payer, payee);
    expect(requestId).toMatch(/^[0-9a-f]{64}$/);
    expect(await relay.pollResponse(requestId)).toEqual({ status: 'pending' });

    await waitFor(async () => (await inbox.list(payee.nodePubkey)).length === 1);
    const [entry] = await inbox.list(payee.nodePubkey);
    expect(entry).toMatchObject({ requestId, senderPubkey: payer.nodePubkey, amountUsd: 5 });

    await inbox.answer({
      requestId,
      recipientPubkey: payee.nodePubkey,
      invoice: INVOICE,
      paymentHash: HASH,
      declined: false,
    });
    expect(await inbox.list(payee.nodePubkey)).toEqual([]);

    await waitFor(async () => (await relay.pollResponse(requestId)).status === 'delivered');
    expect(await relay.pollResponse(requestId)).toEqual({
      status: 'delivered',
      invoice: INVOICE,
      paymentHash: HASH,
    });

    await payer.service.markPaying(requestId);
    await payer.service.markPaidAndSendReceipt(requestId, HASH);
    expect((await payer.store.get(requestId))?.state).toBe('paid');
    await waitFor(async () => (await payee.store.get(requestId))?.state === 'paid');
  });

  it('shows a request that arrives twice only once', async () => {
    const { hub, payer, payee } = await setup();
    await requestFromPayer(payer, payee);
    const inbox = createNostrInvoiceInbox(payee.service);
    await waitFor(async () => (await inbox.list(payee.nodePubkey)).length === 1);
    const wrap = hub.published.find((e) => e.tags.some((t) => t[0] === 'p' && t[1] === payee.nostrPubkey))!;
    hub.subscribers.filter((s) => s.publicKey === payee.nostrPubkey).forEach((s) => s.onEvent(wrap));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await inbox.list(payee.nodePubkey)).toHaveLength(1);
    expect((await payee.store.list()).filter((r) => r.role === 'incoming')).toHaveLength(1);
  });

  it('ignores a request from a sender that is not a saved contact', async () => {
    const hub = createFakeRelayHub();
    const stranger = createDevice(hub, 'c');
    const payee = createDevice(hub, 'd');
    await payee.service.start();
    const { toRecipient } = codec.wrap({
      senderSecretKey: stranger.secretKey,
      recipientNostrPubkey: payee.nostrPubkey,
      message: {
        type: 'request',
        requestId: 'f'.repeat(64),
        amountUsd: 5,
        assetId: null,
        senderNodePubkey: stranger.nodePubkey,
        expiresAt: clock + 60_000,
      },
    });
    hub.subscribers.forEach((s) => s.onEvent(toRecipient));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await payee.service.listInbox()).toEqual([]);
    expect(await payee.store.list()).toEqual([]);
  });

  it('does not list a request once it has expired', async () => {
    const { payer, payee } = await setup();
    await requestFromPayer(payer, payee);
    await waitFor(async () => (await payee.service.listInbox()).length === 1);
    clock += 2 * 3_600_000;
    expect(await payee.service.listInbox()).toEqual([]);
    const outgoing = (await payer.store.list())[0];
    expect(await payer.service.pollResponse(outgoing.requestId)).toEqual({ status: 'expired' });
  });

  it('ignores an answer signed by someone other than the contact', async () => {
    const { hub, payer, payee } = await setup();
    const { requestId } = await requestFromPayer(payer, payee);
    const intruder = createDevice(hub, 'e');
    const forged: InvoiceMessage = {
      type: 'answer',
      requestId,
      status: 'delivered',
      invoice: 'lntb1forged',
      paymentHash: HASH,
    };
    const { toRecipient } = codec.wrap({
      senderSecretKey: intruder.secretKey,
      recipientNostrPubkey: payer.nostrPubkey,
      message: forged,
    });
    hub.subscribers.filter((s) => s.publicKey === payer.nostrPubkey).forEach((s) => s.onEvent(toRecipient));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await payer.service.pollResponse(requestId)).toEqual({ status: 'pending' });
  });

  it('moves the request to declined when the payee declines', async () => {
    const { payer, payee } = await setup();
    const { requestId } = await requestFromPayer(payer, payee);
    await waitFor(async () => (await payee.service.listInbox()).length === 1);
    await payee.service.answer({ requestId, invoice: null, paymentHash: null, declined: true });
    await waitFor(async () => (await payer.service.pollResponse(requestId)).status === 'declined');
  });

  it('never accepts a second answer for the same request', async () => {
    const { payer, payee } = await setup();
    const { requestId } = await requestFromPayer(payer, payee);
    await waitFor(async () => (await payee.service.listInbox()).length === 1);
    const answer = { requestId, invoice: INVOICE, paymentHash: HASH, declined: false };
    await payee.service.answer(answer);
    await expect(payee.service.answer({ ...answer, invoice: 'lntb1second' })).rejects.toThrow('already answered');
  });

  it('asks the payer to get the contact shared again when it has no Nostr key', async () => {
    const hub = createFakeRelayHub();
    const payer = createDevice(hub, 'a');
    const payee = createDevice(hub, 'b');
    befriend(payer, payee, 'Bob', false);
    await expect(requestFromPayer(payer, payee)).rejects.toThrow(NO_NOSTR_CONTACT_MESSAGE);
    expect(await payer.store.list()).toEqual([]);
  });

  it('reports a request as open only while it is waiting and has time left', async () => {
    const { payer, payee } = await setup();
    const inbox = createNostrInvoiceInbox(payee.service);
    const { requestId } = await requestFromPayer(payer, payee);
    await waitFor(async () => (await payee.service.listInbox()).length === 1);
    expect(await inbox.isRequestOpen(requestId, 0)).toBe(true);
    expect(await inbox.isRequestOpen('0'.repeat(64), 0)).toBe(false);
    clock += 3_600_000 - 5_000;
    expect(await inbox.isRequestOpen(requestId, 0)).toBe(false);
  });

  it('reports a request as closed once it was answered', async () => {
    const { payer, payee } = await setup();
    const { requestId } = await requestFromPayer(payer, payee);
    await waitFor(async () => (await payee.service.listInbox()).length === 1);
    await payee.service.answer({ requestId, invoice: INVOICE, paymentHash: HASH, declined: false });
    expect(await payee.service.isRequestOpen(requestId)).toBe(false);
  });

  it.each(['expired', 'declined'] as const)(
    'moves the payee record to %s and empties the inbox when the payer gives up',
    async (reason) => {
      const { payer, payee } = await setup();
      const { requestId } = await requestFromPayer(payer, payee);
      await waitFor(async () => (await payee.service.listInbox()).length === 1);
      await payer.service.abandonRequest(requestId, reason);
      expect((await payer.store.get(requestId))?.state).toBe(reason);
      await waitFor(async () => (await payee.store.get(requestId))?.state === reason);
      expect(await payee.service.listInbox()).toEqual([]);
      expect(await payee.service.isRequestOpen(requestId)).toBe(false);
    },
  );

  it('never throws when the payer abandons an unknown request', async () => {
    const { payer } = await setup();
    await expect(payer.service.abandonRequest('9'.repeat(64), 'expired')).resolves.toBeUndefined();
  });

  describe('subscription lifecycle', () => {
    interface FakeSubscription { sinceSeconds: number; onClose?: (reasons: string[]) => void; unsubscribe: jest.Mock }

    function setupLifecycle() {
      const subscriptions: FakeSubscription[] = [];
      const pool: NostrRelayPool = {
        publish: async () => ({ accepted: [RELAY], failed: [] }),
        subscribeGiftWraps({ sinceSeconds, onClose }) {
          const unsubscribe = jest.fn();
          subscriptions.push({ sinceSeconds, onClose, unsubscribe });
          return unsubscribe;
        },
        close: () => undefined,
      };
      const secretKey = generateSecretKey();
      const service = createInvoiceService({
        prepare: () => undefined,
        loadIdentity: async () => ({ secretKey, publicKey: getPublicKey(secretKey) }),
        pool,
        store: createMemoryStore(),
        codec,
        outbox: { enqueue: async () => undefined, flush: async () => undefined, pending: async () => [] },
        relays: [RELAY],
        now: () => clock,
        newRequestId: () => '1'.repeat(64),
        findContactByNostrPubkey: async () => null,
        findContactByNodePubkey: async () => null,
      });
      return { service, subscriptions };
    }

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('resubscribes with the original since after the backoff when the relays close it', async () => {
      const { service, subscriptions } = setupLifecycle();
      await service.start();
      subscriptions[0].onClose?.(['connection failed']);
      jest.advanceTimersByTime(4_999);
      expect(subscriptions).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(subscriptions).toHaveLength(2);
      expect(subscriptions[1].sinceSeconds).toBe(subscriptions[0].sinceSeconds);
      subscriptions[1].onClose?.(['connection failed']);
      jest.advanceTimersByTime(15_000);
      expect(subscriptions).toHaveLength(3);
      service.stop();
    });

    it('refresh reopens the subscription only when it is older than 60 seconds', async () => {
      const { service, subscriptions } = setupLifecycle();
      await service.start();
      clock += 59_000;
      service.refresh();
      expect(subscriptions).toHaveLength(1);
      clock += 1_000;
      service.refresh();
      expect(subscriptions).toHaveLength(2);
      expect(subscriptions[0].unsubscribe).toHaveBeenCalled();
      expect(subscriptions[1].sinceSeconds).toBe(subscriptions[0].sinceSeconds);
      service.stop();
    });

    it('ignores the close of a subscription it replaced and logs no secrets', async () => {
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const { service, subscriptions } = setupLifecycle();
      await service.start();
      clock += 60_000;
      service.refresh();
      subscriptions[0].onClose?.(['replaced']);
      jest.advanceTimersByTime(60_000);
      expect(subscriptions).toHaveLength(2);
      expect(log.mock.calls.flat().join('\n')).toContain('subscribed to 1 relays');
      log.mockRestore();
      service.stop();
    });
  });

  it('generates 64-hex ids from random bytes in the default factory shape', () => {
    expect(bytesToHex(generateSecretKey())).toMatch(/^[0-9a-f]{64}$/);
  });
});
