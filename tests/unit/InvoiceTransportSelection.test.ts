import { createLspInvoiceInbox } from '../../src/services/metevo/invoiceRelay';
import { isNostrTransport } from '../../src/services/metevo/nostr/invoiceService';

jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));

describe('invoice transport selection', () => {
  it('defaults to the LSP transport', () => {
    expect(isNostrTransport()).toBe(false);
  });

  it('the LSP inbox forwards exactly the calls the hook used to make', async () => {
    const client = {
      listInvoiceInbox: jest.fn(async () => []),
      answerInvoiceRequest: jest.fn(async () => undefined),
    };
    const inbox = createLspInvoiceInbox(client as never);
    await inbox.list('02' + 'a'.repeat(64));
    const params = {
      requestId: 'f'.repeat(64),
      recipientPubkey: '02' + 'a'.repeat(64),
      invoice: 'lntb1x',
      paymentHash: null,
      declined: false,
    };
    await inbox.answer(params);
    expect(client.listInvoiceInbox).toHaveBeenCalledWith('02' + 'a'.repeat(64));
    expect(client.answerInvoiceRequest).toHaveBeenCalledWith(params);
  });
});
