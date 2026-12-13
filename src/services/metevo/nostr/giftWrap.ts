import { verifyEvent } from 'nostr-tools/pure';
import { getPublicKey } from 'nostr-tools/pure';
import { getConversationKey, decrypt } from 'nostr-tools/nip44';
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59';
import { encodeInvoiceMessage, parseInvoiceMessage } from './invoiceProtocol';
import { HEX64_PATTERN } from './types';
import type { GiftWrapCodec, NostrEvent, ReceivedInvoiceMessage } from './types';

const RUMOR_KIND = 14;
const SEAL_KIND = 13;
const GIFT_WRAP_KIND = 1059;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function decryptJson(payload: string, ownSecretKey: Uint8Array, senderPubkey: string): unknown {
  return JSON.parse(decrypt(payload, getConversationKey(ownSecretKey, senderPubkey)));
}

function unwrap(event: NostrEvent, ownSecretKey: Uint8Array): ReceivedInvoiceMessage | null {
  if (event.kind !== GIFT_WRAP_KIND || !verifyEvent(event)) return null;
  const seal = decryptJson(event.content, ownSecretKey, event.pubkey);
  if (!isRecord(seal) || seal.kind !== SEAL_KIND) return null;
  if (!verifyEvent(seal as unknown as NostrEvent)) return null;
  const sealPubkey = seal.pubkey as string;
  const rumor = decryptJson(seal.content as string, ownSecretKey, sealPubkey);
  if (!isRecord(rumor) || rumor.kind !== RUMOR_KIND) return null;
  // Without this, anyone could seal a rumor that claims another author.
  if (rumor.pubkey !== sealPubkey || !HEX64_PATTERN.test(sealPubkey)) return null;
  if (typeof rumor.id !== 'string' || typeof rumor.created_at !== 'number') return null;
  const message = parseInvoiceMessage(rumor.tags);
  if (message === null) return null;
  return {
    message,
    senderNostrPubkey: sealPubkey,
    rumorId: rumor.id,
    createdAt: rumor.created_at,
  };
}

export function createGiftWrapCodec(): GiftWrapCodec {
  return {
    wrap({ senderSecretKey, recipientNostrPubkey, message, relayHint }) {
      const { content, tags } = encodeInvoiceMessage(message);
      const rumor = createRumor(
        {
          kind: RUMOR_KIND,
          content,
          tags: [
            ...tags,
            relayHint === undefined
              ? ['p', recipientNostrPubkey]
              : ['p', recipientNostrPubkey, relayHint],
          ],
        },
        senderSecretKey,
      );
      const wrapFor = (pubkey: string) =>
        createWrap(createSeal(rumor, senderSecretKey, pubkey), pubkey);
      return {
        toRecipient: wrapFor(recipientNostrPubkey),
        toSelf: wrapFor(getPublicKey(senderSecretKey)),
      };
    },
    unwrap(event, ownSecretKey) {
      try {
        return unwrap(event, ownSecretKey);
      } catch {
        return null;
      }
    },
  };
}
