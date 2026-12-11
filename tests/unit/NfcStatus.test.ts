jest.mock('../../src/services/metevo/contactNfc', () => ({ getContactNfcStatus: jest.fn() }));

import { nfcUnavailableNote } from '../../src/hooks/useNfcStatus';

test('explains why an in-person payment cannot start', () => {
  expect(nfcUnavailableNote('unsupported')).toMatch(/no NFC/);
  expect(nfcUnavailableNote('disabled')).toMatch(/Turn it on/);
  expect(nfcUnavailableNote('ready')).toBeNull();
});
