import type { InPersonStage } from '../hooks/useInPersonPayment';
import type { PaymentFlowStage } from '../hooks/usePaymentFlow';
import { BackAction, IGNORE_BACK } from './backActionStack';

/**
 * What Android Back does in each stage of the money cards. Each table
 * mirrors the on-screen way out of the stage; null closes the card, and
 * IGNORE_BACK swallows the key while money is moving.
 */

export type ReceiveStage =
  | 'compose'
  | 'creating'
  | 'waiting'
  | 'received'
  | 'request-error'
  | 'local-preparing'
  | 'local-serving'
  | 'local-received'
  | 'local-error';

export function receiveBackAction(
  stage: ReceiveStage,
  actions: { stopWaiting: BackAction; stopLocalReceive: BackAction; backToCompose: BackAction },
): BackAction | null {
  switch (stage) {
    case 'compose':
      return null;
    case 'creating':
      return IGNORE_BACK;
    case 'waiting':
      return actions.stopWaiting;
    case 'local-preparing':
    case 'local-serving':
      return actions.stopLocalReceive;
    case 'received':
    case 'request-error':
    case 'local-received':
    case 'local-error':
      return actions.backToCompose;
  }
}

export function sendPaymentBackAction(stage: PaymentFlowStage, finish: BackAction): BackAction {
  const moneyMoving = stage === 'authorizing' || stage === 'submitting' || stage === 'watching';
  return moneyMoving ? IGNORE_BACK : finish;
}

export function inPersonBackAction(stage: InPersonStage, finish: BackAction): BackAction {
  return stage === 'paying' || stage === 'watching' ? IGNORE_BACK : finish;
}

export type InvoiceRequestStage = 'review' | 'creating' | 'sent' | 'declined' | 'expired' | 'error';

export function invoiceRequestBackAction(
  stage: InvoiceRequestStage,
  leaveUnanswered: BackAction,
): BackAction | null {
  if (stage === 'creating') return IGNORE_BACK;
  return stage === 'review' ? leaveUnanswered : null;
}
