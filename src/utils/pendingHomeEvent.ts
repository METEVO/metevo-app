/** Shared shell policy: automatic events wait for the user's current task
 * and voice turn; an invoice gets priority over importing metadata. A newer
 * relayed invoice request replaces an open invoice-request card, so the
 * payer waiting on it is never left to time out unseen. */
export function pendingHomeEvent(state: {
  walletReady: boolean;
  cardBusy: boolean;
  invoiceCardOpen: boolean;
  voiceBusy: boolean;
  hasInvoice: boolean;
  hasContact: boolean;
}): 'invoice-request' | 'import-contact' | null {
  if (!state.walletReady || state.voiceBusy) return null;
  if (state.hasInvoice && (!state.cardBusy || state.invoiceCardOpen)) return 'invoice-request';
  if (state.cardBusy) return null;
  return state.hasContact ? 'import-contact' : null;
}
