import * as SecureStore from 'expo-secure-store';
import { readOwnContactDetails, readOwnContactName, saveOwnContact } from '../../src/services/metevo/ownContact';

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => { mockStore.set(key, value); }),
}));
const NODE = `02${'ab'.repeat(32)}`;
const OTHER_NODE = `03${'cd'.repeat(32)}`;

beforeEach(() => { mockStore.clear(); jest.clearAllMocks(); });

test('sharing name belongs to exactly the current wallet node, not the contact book', async () => {
  expect(await readOwnContactName(NODE)).toBeNull();
  expect(await saveOwnContact(' Alice ', NODE.toUpperCase())).toEqual({ name: 'Alice', nodePubkey: NODE });
  expect(await readOwnContactName(NODE)).toBe('Alice');
  expect(await readOwnContactName(OTHER_NODE)).toBeNull();
  expect(mockStore.has('metevo.contacts.index')).toBe(false);
});

test('invalid name or missing/invalid node cannot be persisted', async () => {
  await expect(saveOwnContact('', NODE)).rejects.toThrow();
  await expect(saveOwnContact('Alice', 'missing')).rejects.toThrow();
  await expect(readOwnContactName('')).rejects.toThrow();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

test('a corrupt stored name asks for a name again rather than sharing invalid data', async () => {
  mockStore.set(`metevo.contacts.self.${NODE}`, '\u202eInvalid');
  expect(await readOwnContactName(NODE)).toBeNull();
});

test('storage failures propagate so the UI can retry instead of claiming a saved name', async () => {
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('store failed'));
  await expect(saveOwnContact('Alice', NODE)).rejects.toThrow('store failed');
  expect(await readOwnContactName(NODE)).toBeNull();
});

test('optional phone and email are kept field by field when saving again without them', async () => {
  expect(await readOwnContactDetails(NODE)).toEqual({});
  expect(await saveOwnContact('Alice', NODE, { phone: '+39 333 123 4567', email: ' ' })).toEqual({
    name: 'Alice', nodePubkey: NODE, phone: '+393331234567',
  });
  expect(await readOwnContactDetails(NODE)).toEqual({ phone: '+393331234567' });
  expect(await readOwnContactDetails(OTHER_NODE)).toEqual({});

  // Adding email preserves phone; calling without details or with blanks keeps both.
  expect(await saveOwnContact('Alice', NODE, { email: 'Alice@Example.com' })).toEqual({
    name: 'Alice', nodePubkey: NODE, phone: '+393331234567', email: 'alice@example.com',
  });
  await saveOwnContact('Alice R.', NODE);
  expect(await readOwnContactDetails(NODE)).toEqual({
    phone: '+393331234567', email: 'alice@example.com',
  });
  await saveOwnContact('Alice R.', NODE, { phone: ' ', email: '' });
  expect(await readOwnContactDetails(NODE)).toEqual({
    phone: '+393331234567', email: 'alice@example.com',
  });
});

test('invalid phone or email is rejected before anything is stored', async () => {
  await expect(saveOwnContact('Alice', NODE, { phone: '333' })).rejects.toThrow('country code');
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

test('corrupt saved details share nothing', async () => {
  mockStore.set(`metevo.contacts.self.${NODE}.details`, '{"phone":"bad"}');
  expect(await readOwnContactDetails(NODE)).toEqual({});
});
