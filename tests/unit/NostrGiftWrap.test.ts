import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59';
import { createGiftWrapCodec } from '../../src/services/metevo/nostr/giftWrap';
import { encodeInvoiceMessage } from '../../src/services/metevo/nostr/invoiceProtocol';
import type { InvoiceMessage } from '../../src/services/metevo/nostr/types';

const REQUEST_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const codec = createGiftWrapCodec();
const alice = generateSecretKey();
const bob = generateSecretKey();
const bobPub = getPublicKey(bob);
const alicePub = getPublicKey(alice);

const messages: InvoiceMessage[] = [
  {
    type: 'request',
    requestId: REQUEST_ID,
    amountUsd: 20,
    assetId: null,
    senderNodePubkey: null,
    expiresAt: 1_800_000_000_000,
  },
  {
    type: 'answer',
    requestId: REQUEST_ID,
    status: 'delivered',
    invoice: 'lnbcrt1abc',
    paymentHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  },
  { type: 'receipt', requestId: REQUEST_ID, status: 'declined', paymentHash: null, preimage: null },
];

describe('gift wrap codec', () => {
  it.each(messages)('round trips %#', (message) => {
    const { toRecipient, toSelf } = codec.wrap({
      senderSecretKey: alice,
      recipientNostrPubkey: bobPub,
      message,
    });
    const received = codec.unwrap(toRecipient, bob);
    expect(received?.message).toEqual(message);
    expect(received?.senderNostrPubkey).toBe(alicePub);
    expect(codec.unwrap(toSelf, alice)?.message).toEqual(message);
    expect(codec.unwrap(toSelf, alice)?.rumorId).toBe(received?.rumorId);
  });

  it('addresses the wraps to the right pubkeys', () => {
    const { toRecipient, toSelf } = codec.wrap({
      senderSecretKey: alice,
      recipientNostrPubkey: bobPub,
      message: messages[0],
      relayHint: 'ws://127.0.0.1:7777',
    });
    expect(toRecipient.kind).toBe(1059);
    expect(toRecipient.tags).toContainEqual(['p', bobPub]);
    expect(toSelf.tags).toContainEqual(['p', alicePub]);
  });

  it('returns null for the wrong key', () => {
    const { toRecipient } = codec.wrap({
      senderSecretKey: alice,
      recipientNostrPubkey: bobPub,
      message: messages[0],
    });
    expect(codec.unwrap(toRecipient, generateSecretKey())).toBeNull();
  });

  it('returns null for tampered or malformed events', () => {
    const { toRecipient } = codec.wrap({
      senderSecretKey: alice,
      recipientNostrPubkey: bobPub,
      message: messages[0],
    });
    expect(codec.unwrap({ ...toRecipient, content: toRecipient.content.slice(2) }, bob)).toBeNull();
    expect(codec.unwrap({ ...toRecipient, kind: 1 }, bob)).toBeNull();
    expect(codec.unwrap({ ...toRecipient, sig: '00'.repeat(64) }, bob)).toBeNull();
    expect(codec.unwrap({} as never, bob)).toBeNull();
  });

  it('returns null for a kind-14 rumor that is not a METEVO message', () => {
    const rumor = createRumor({ kind: 14, content: 'hi', tags: [['p', bobPub]] }, alice);
    const wrap = createWrap(createSeal(rumor, alice, bobPub), bobPub);
    expect(codec.unwrap(wrap, bob)).toBeNull();
  });

  it('returns null when the seal author differs from the rumor author', () => {
    const attacker = generateSecretKey();
    const { content, tags } = encodeInvoiceMessage(messages[1]);
    const rumor = createRumor({ kind: 14, content, tags }, alice);
    const wrap = createWrap(createSeal(rumor, attacker, bobPub), bobPub);
    expect(codec.unwrap(wrap, bob)).toBeNull();
  });

  it('wraps the same message twice with different wrap ids and the same content', () => {
    const params = { senderSecretKey: alice, recipientNostrPubkey: bobPub, message: messages[1] };
    const first = codec.wrap(params).toRecipient;
    const second = codec.wrap(params).toRecipient;
    expect(first.id).not.toBe(second.id);
    expect(codec.unwrap(first, bob)?.message).toEqual(codec.unwrap(second, bob)?.message);
  });
});
