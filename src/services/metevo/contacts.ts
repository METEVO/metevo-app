import * as SecureStore from 'expo-secure-store';

import { normalizeContactEmail, normalizeContactPhone } from './contactFields';
import { isAllowedNostrRelayUrl } from '../../utils/nostrRelayUrl';

/**
 * Local contact book for in-person payment verification.
 *
 * Non-secret metadata only (name, node pubkey, optional phone, email, Nostr pubkey and relays):
 * stored WITHOUT the biometric gate (unlike seeds) but still device-local.
 * The in-person payer flow compares the receiver's node id against this
 * list and shows the known/unknown state before any money moves.
 *
 * People known only by phone or email are kept in a separate pending list:
 * they cannot be paid, so payment lookups never see them.
 */

export interface ContactDetails {
  /** E.164, e.g. +393331234567. */
  phone?: string;
  /** Lowercased. */
  email?: string;
}

/** How a contact is reached over Nostr; shared in contact links, never used to address a payment. */
export interface NostrContactFields {
  /** x-only Nostr pubkey, 64 lowercase hex chars. */
  nostrPubkey?: string;
  /** Preferred relays (wss://, or ws:// in development), at most MAX_CONTACT_RELAYS. */
  relays?: string[];
}

export const MAX_CONTACT_RELAYS = 3;

export interface StoredContact extends ContactDetails, NostrContactFields {
  name: string;
  /** Lowercased compressed node pubkey (66 hex chars). */
  nodePubkey: string;
  addedAt: string;
}

/** Someone to ask for a METEVO contact; becomes a StoredContact once their
 * node pubkey arrives through an imported link. */
export interface PendingContact extends ContactDetails {
  id: string;
  name: string;
  addedAt: string;
  /** Last contact request sent through the relay, if any. */
  requestId?: string;
  requestedAt?: string;
}

const CONTACTS_KEY = 'metevo.contacts.index';
const PENDING_CONTACTS_KEY = 'metevo.contacts.pending';

/** Compressed secp256k1 key: the only recipient identity a payment can use. */
const NODE_PUBKEY_PATTERN = /^(02|03)[0-9a-f]{64}$/i;

export function isValidNodePubkey(nodePubkey: string): boolean {
  return NODE_PUBKEY_PATTERN.test(nodePubkey.trim());
}

const NOSTR_PUBKEY_PATTERN = /^[0-9a-f]{64}$/;

export function isValidNostrPubkey(nostrPubkey: string): boolean {
  return NOSTR_PUBKEY_PATTERN.test(nostrPubkey.trim().toLowerCase());
}

function normalizePubkey(nodePubkey: string): string {
  return nodePubkey.trim().toLowerCase();
}

// Cyrillic and Greek letters drawn like Latin ones: "Alice" spelled with a
// Cyrillic A must count as the same name as the Latin one.
const LOOKALIKES: Record<string, string> = Object.fromEntries(
  (
    [
      [0x430, 'a'], [0x432, 'b'], [0x441, 'c'], [0x435, 'e'], [0x4bb, 'h'], [0x456, 'i'],
      [0x458, 'j'], [0x43a, 'k'], [0x43c, 'm'], [0x43d, 'h'], [0x43e, 'o'], [0x440, 'p'],
      [0x442, 't'], [0x443, 'y'], [0x445, 'x'], [0x455, 's'], [0x501, 'd'], [0x4cf, 'l'],
      [0x3b1, 'a'], [0x3b2, 'b'], [0x3b5, 'e'], [0x3b7, 'n'], [0x3b9, 'i'], [0x3ba, 'k'],
      [0x3bd, 'v'], [0x3bf, 'o'], [0x3c1, 'p'], [0x3c4, 't'], [0x3c5, 'u'], [0x3c7, 'x'],
    ] as const
  ).map(([code, latin]) => [String.fromCodePoint(code), latin]),
);

function normalizeNameKey(name: string): string {
  return Array.from(name.trim().normalize('NFC').toLowerCase(), (char) => LOOKALIKES[char] ?? char).join('');
}

/** Refuses a name that mixes alphabets, the usual way to imitate a contact. */
function assertSingleScriptName(name: string): void {
  const scripts = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u].filter((script) =>
    script.test(name),
  );
  if (scripts.length > 1) {
    throw new Error('contact name mixes letters from different alphabets');
  }
}

function normalizeDetails(details: ContactDetails = {}): ContactDetails {
  const phone = details.phone?.trim() ? normalizeContactPhone(details.phone) : undefined;
  const email = details.email?.trim() ? normalizeContactEmail(details.email) : undefined;
  return {
    ...(phone === undefined ? {} : { phone }),
    ...(email === undefined ? {} : { email }),
  };
}

function normalizeNostrFields(fields: NostrContactFields = {}): NostrContactFields {
  const nostrPubkey = fields.nostrPubkey?.trim().toLowerCase();
  if (nostrPubkey !== undefined && !isValidNostrPubkey(nostrPubkey)) {
    throw new Error('contact nostr pubkey is invalid');
  }
  if (fields.relays !== undefined) {
    if (
      fields.relays.length > MAX_CONTACT_RELAYS ||
      fields.relays.some((relay) => !isAllowedNostrRelayUrl(relay))
    ) {
      throw new Error('contact relays are invalid');
    }
  }
  return {
    ...(nostrPubkey === undefined ? {} : { nostrPubkey }),
    ...(fields.relays === undefined || fields.relays.length === 0 ? {} : { relays: [...fields.relays] }),
  };
}

function sharesDetail(entry: ContactDetails, details: ContactDetails): boolean {
  return (
    (details.phone !== undefined && entry.phone === details.phone) ||
    (details.email !== undefined && entry.email === details.email)
  );
}

function sameName(left: string, right: string): boolean {
  return normalizeNameKey(left) === normalizeNameKey(right);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

async function readList<T>(key: string, isEntry: (entry: Record<string, unknown>) => boolean): Promise<T[]> {
  const raw = await SecureStore.getItemAsync(key);
  if (raw === null) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    // Never treat a damaged list as empty: the next save would replace it.
    throw new ContactsDamagedError();
  }
  return parsed.filter(
    (entry) => typeof entry === 'object' && entry !== null && isEntry(entry),
  ) as T[];
}

/** The saved contact list cannot be read; it is left untouched. */
export class ContactsDamagedError extends Error {
  constructor() {
    super('The saved contacts could not be read. They were left untouched.');
    this.name = 'ContactsDamagedError';
  }
}

function readIndex(): Promise<StoredContact[]> {
  return readList<StoredContact>(
    CONTACTS_KEY,
    (entry) =>
      typeof entry.name === 'string' &&
      typeof entry.nodePubkey === 'string' &&
      isOptionalString(entry.phone) &&
      isOptionalString(entry.email) &&
      isOptionalString(entry.nostrPubkey) &&
      (entry.relays === undefined ||
        (Array.isArray(entry.relays) &&
          entry.relays.length <= MAX_CONTACT_RELAYS &&
          entry.relays.every((relay) => typeof relay === 'string' && isAllowedNostrRelayUrl(relay)))),
  );
}

function readPending(): Promise<PendingContact[]> {
  return readList<PendingContact>(
    PENDING_CONTACTS_KEY,
    (entry) =>
      typeof entry.id === 'string' &&
      typeof entry.name === 'string' &&
      isOptionalString(entry.phone) &&
      isOptionalString(entry.email),
  );
}

export async function listContacts(): Promise<StoredContact[]> {
  return readIndex();
}

export async function listPendingContacts(): Promise<PendingContact[]> {
  return readPending();
}

/** Adds (or refreshes) a contact; idempotent per node pubkey. A phone or
 * email that is missing or blank keeps its saved value, so re-adding a contact
 * never erases its details; the same holds for a shared Nostr pubkey and
 * relays, which are replaced only by newly shared values. A pending contact with the same
 * phone or email is completed: it leaves the pending list. */
export async function rememberContact(
  name: string,
  nodePubkey: string,
  details?: ContactDetails,
  nostr?: NostrContactFields,
): Promise<StoredContact> {
  const pubkey = normalizePubkey(nodePubkey);
  const trimmedName = name.trim().normalize('NFC');
  if (trimmedName.length === 0) {
    throw new Error('contact name is required');
  }
  if (/[\u0000-\u001f\u007f-\u009f]|\p{Cf}/u.test(name)) {
    throw new Error('contact name contains invisible or control characters');
  }
  assertSingleScriptName(trimmedName);
  if (!isValidNodePubkey(pubkey)) {
    throw new Error('contact node pubkey is invalid');
  }
  const providedDetails = normalizeDetails(details);
  const providedNostr = normalizeNostrFields(nostr);
  const [contacts, pending] = await Promise.all([readIndex(), readPending()]);
  const existing = contacts.findIndex((entry) => entry.nodePubkey === pubkey);
  const phone = providedDetails.phone ?? (existing >= 0 ? contacts[existing].phone : undefined);
  const email = providedDetails.email ?? (existing >= 0 ? contacts[existing].email : undefined);
  const savedDetails: ContactDetails = {
    ...(phone === undefined ? {} : { phone }),
    ...(email === undefined ? {} : { email }),
  };
  const nostrPubkey = providedNostr.nostrPubkey ?? (existing >= 0 ? contacts[existing].nostrPubkey : undefined);
  const relays = providedNostr.relays ?? (existing >= 0 ? contacts[existing].relays : undefined);
  const savedNostr: NostrContactFields = {
    ...(nostrPubkey === undefined ? {} : { nostrPubkey }),
    ...(relays === undefined ? {} : { relays }),
  };
  const completed =
    pending.find((entry) => sameName(entry.name, trimmedName) && sharesDetail(entry, savedDetails)) ??
    null;
  // A spoken name must resolve to exactly one node, so two contacts cannot
  // share a name: otherwise "send to Alice" could pay the wrong node.
  const clash =
    contacts.some((entry) => entry.nodePubkey !== pubkey && sameName(entry.name, trimmedName)) ||
    pending.some((entry) => entry !== completed && sameName(entry.name, trimmedName));
  if (clash) {
    throw new Error('another contact already uses that name');
  }
  const entry: StoredContact = {
    name: trimmedName,
    nodePubkey: pubkey,
    ...savedDetails,
    ...savedNostr,
    addedAt: existing >= 0 ? contacts[existing].addedAt : new Date().toISOString(),
  };
  if (existing >= 0) {
    contacts[existing] = entry;
  } else {
    contacts.push(entry);
  }
  await SecureStore.setItemAsync(CONTACTS_KEY, JSON.stringify(contacts));
  if (completed !== null) {
    await SecureStore.setItemAsync(
      PENDING_CONTACTS_KEY,
      JSON.stringify(pending.filter((candidate) => candidate !== completed)),
    );
  }
  return entry;
}

/** Saves someone known only by phone or email. They cannot be paid until
 * their METEVO contact arrives and completes the entry. */
export async function rememberPendingContact(name: string, details: ContactDetails): Promise<PendingContact> {
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    throw new Error('contact name is required');
  }
  assertSingleScriptName(trimmedName);
  const normalizedDetails = normalizeDetails(details);
  if (normalizedDetails.phone === undefined && normalizedDetails.email === undefined) {
    throw new Error('a phone number or an email is required');
  }
  const [contacts, pending] = await Promise.all([readIndex(), readPending()]);
  if ([...contacts, ...pending].some((entry) => sameName(entry.name, trimmedName))) {
    throw new Error('another contact already uses that name');
  }
  if ([...contacts, ...pending].some((entry) => sharesDetail(entry, normalizedDetails))) {
    throw new Error('another contact already uses that phone or email');
  }
  const entry: PendingContact = {
    id: `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: trimmedName,
    ...normalizedDetails,
    addedAt: new Date().toISOString(),
  };
  await SecureStore.setItemAsync(PENDING_CONTACTS_KEY, JSON.stringify([...pending, entry]));
  return entry;
}

export async function markPendingContactRequested(id: string, requestId: string): Promise<PendingContact> {
  const pending = await readPending();
  const index = pending.findIndex((entry) => entry.id === id);
  if (index < 0) {
    throw new Error('pending contact not found');
  }
  pending[index] = { ...pending[index], requestId, requestedAt: new Date().toISOString() };
  await SecureStore.setItemAsync(PENDING_CONTACTS_KEY, JSON.stringify(pending));
  return pending[index];
}

export async function forgetPendingContact(id: string): Promise<void> {
  const pending = await readPending();
  await SecureStore.setItemAsync(
    PENDING_CONTACTS_KEY,
    JSON.stringify(pending.filter((entry) => entry.id !== id)),
  );
}

export async function isKnownContact(nodePubkey: string): Promise<boolean> {
  const pubkey = normalizePubkey(nodePubkey);
  const contacts = await readIndex();
  return contacts.some((entry) => entry.nodePubkey === pubkey);
}

/** The contact whose label matches the spoken recipient (case-insensitive). */
export async function findContactByName(name: string): Promise<StoredContact | null> {
  const needle = normalizeNameKey(name);
  if (needle.length === 0) {
    return null;
  }
  const contacts = await readIndex();
  return contacts.find((entry) => normalizeNameKey(entry.name) === needle) ?? null;
}

/** The contact that owns a node pubkey, used to name an incoming request. */
export async function findContactByPubkey(nodePubkey: string): Promise<StoredContact | null> {
  const pubkey = normalizePubkey(nodePubkey);
  const contacts = await readIndex();
  return contacts.find((entry) => entry.nodePubkey === pubkey) ?? null;
}

/** The contact that owns a Nostr pubkey (64 hex), used to name an incoming invoice request. */
export async function findContactByNostrPubkey(nostrPubkey: string): Promise<StoredContact | null> {
  const needle = nostrPubkey.trim().toLowerCase();
  const contacts = await readIndex();
  return contacts.find((entry) => entry.nostrPubkey === needle) ?? null;
}

export async function forgetContact(nodePubkey: string): Promise<void> {
  const pubkey = normalizePubkey(nodePubkey);
  const contacts = await readIndex();
  const remaining = contacts.filter((entry) => entry.nodePubkey !== pubkey);
  await SecureStore.setItemAsync(CONTACTS_KEY, JSON.stringify(remaining));
}

