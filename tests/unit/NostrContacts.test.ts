import { npubEncode } from 'nostr-tools/nip19';

import { decodeContactLink, encodeContactLink } from '../../src/services/metevo/contactLink';
import {
  findContactByNostrPubkey,
  listContacts,
  rememberContact,
} from '../../src/services/metevo/contacts';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
}));

const mockStore = new Map<string, string>();

const NODE = '02' + 'a'.repeat(64);
const NOSTR = 'b'.repeat(62) + '0c';
const RELAY = 'wss://relay.example.com';

beforeEach(() => mockStore.clear());

describe('contact links with a Nostr identity', () => {
  it('round-trips npub and relays', () => {
    const link = encodeContactLink({ name: 'Alice', nodePubkey: NODE, nostrPubkey: NOSTR, relays: [RELAY, 'ws://127.0.0.1:7777'] });
    expect(link).toContain('npub=' + npubEncode(NOSTR));
    expect(decodeContactLink(link)).toEqual({
      name: 'Alice',
      nodePubkey: NODE,
      nostrPubkey: NOSTR,
      relays: [RELAY, 'ws://127.0.0.1:7777'],
    });
  });

  it('keeps old links without npub exactly as before', () => {
    const link = `metevo://contact?v=1&name=Alice&node=${NODE}`;
    expect(decodeContactLink(link)).toEqual({ name: 'Alice', nodePubkey: NODE });
    expect(encodeContactLink({ name: 'Alice', nodePubkey: NODE })).toBe(link);
  });

  it('rejects a malformed or non-npub value', () => {
    for (const npub of ['npub1notvalid', 'abc', npubEncode(NOSTR).slice(0, -2) + 'qq']) {
      expect(() => decodeContactLink(`metevo://contact?v=2&name=Alice&node=${NODE}&npub=${npub}`)).toThrow(
        expect.objectContaining({ name: 'ContactLinkError', code: 'malformed' }),
      );
    }
  });

  it('rejects npub or relays inside a v1 link', () => {
    expect(() =>
      decodeContactLink(`metevo://contact?v=1&name=Alice&node=${NODE}&npub=${npubEncode(NOSTR)}`),
    ).toThrow(expect.objectContaining({ code: 'malformed' }));
  });

  it('limits relays to three valid ws/wss urls', () => {
    const base = `metevo://contact?v=2&name=Alice&node=${NODE}`;
    const relay = (host: string) => `&relay=${encodeURIComponent('wss://' + host)}`;
    expect(decodeContactLink(base + relay('a.io') + relay('b.io') + relay('c.io')).relays).toHaveLength(3);
    expect(() => decodeContactLink(base + relay('a.io') + relay('b.io') + relay('c.io') + relay('d.io'))).toThrow(
      expect.objectContaining({ code: 'malformed' }),
    );
    for (const bad of ['https://a.io', 'wss://', 'relay.io', 'wss://a io', 'ws://evil.example', 'ws://10.0.0.1:7777']) {
      expect(() => decodeContactLink(base + '&relay=' + encodeURIComponent(bad))).toThrow(
        expect.objectContaining({ code: 'malformed' }),
      );
    }
    expect(decodeContactLink(base + '&relay=' + encodeURIComponent('ws://127.0.0.1:7777')).relays)
      .toEqual(['ws://127.0.0.1:7777']);
  });

  it('refuses to encode an invalid nostr key or too many relays', () => {
    expect(() => encodeContactLink({ name: 'Alice', nodePubkey: NODE, nostrPubkey: 'zz' })).toThrow();
    expect(() =>
      encodeContactLink({ name: 'Alice', nodePubkey: NODE, relays: ['wss://a.io', 'wss://b.io', 'wss://c.io', 'wss://d.io'] }),
    ).toThrow();
  });
});

describe('stored contacts with a Nostr identity', () => {
  it('merges newly shared fields into an existing contact and keeps them on later updates', async () => {
    await rememberContact('Alice', NODE);
    const updated = await rememberContact('Alice', NODE, undefined, { nostrPubkey: NOSTR, relays: [RELAY] });
    expect(updated).toMatchObject({ nostrPubkey: NOSTR, relays: [RELAY] });
    const afterPhone = await rememberContact('Alice', NODE, { phone: '+393331234567' });
    expect(afterPhone).toMatchObject({ nostrPubkey: NOSTR, relays: [RELAY], phone: '+393331234567' });
    expect(await listContacts()).toHaveLength(1);
  });

  it('finds a contact by nostr pubkey, case-insensitively, and null when unknown', async () => {
    await rememberContact('Alice', NODE, undefined, { nostrPubkey: NOSTR });
    expect((await findContactByNostrPubkey(NOSTR.toUpperCase()))?.name).toBe('Alice');
    expect(await findContactByNostrPubkey('c'.repeat(64))).toBeNull();
  });

  it('still reads stored contacts that have no nostr fields', async () => {
    mockStore.set('metevo.contacts.index', JSON.stringify([{ name: 'Bob', nodePubkey: NODE, addedAt: 'x' }]));
    expect(await listContacts()).toHaveLength(1);
    expect(await findContactByNostrPubkey(NOSTR)).toBeNull();
  });

  it('rejects an invalid nostr pubkey', async () => {
    await expect(rememberContact('Alice', NODE, undefined, { nostrPubkey: 'nope' })).rejects.toThrow();
  });
});
