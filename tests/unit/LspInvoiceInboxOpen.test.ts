import { createLspInvoiceInbox } from '../../src/services/metevo/invoiceRelay';
import type { MetevoLspClient } from '../../src/services/metevo/lsp-api';

describe('LSP inbox isRequestOpen', () => {
  const inbox = createLspInvoiceInbox({} as MetevoLspClient);

  it('answers from the expiry alone', async () => {
    expect(await inbox.isRequestOpen('a'.repeat(64), Date.now() + 120_000)).toBe(true);
    expect(await inbox.isRequestOpen('a'.repeat(64), Date.now() + 5_000)).toBe(false);
    expect(await inbox.isRequestOpen('a'.repeat(64), Date.now() - 1)).toBe(false);
  });
});
