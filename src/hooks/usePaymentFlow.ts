import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ASSET, wholeToBaseUnits } from '../config/asset';
import { ENV } from '../config/env';
import {
  InvoiceRelay,
  createLspInvoiceRelay,
  createMockInvoiceRelay,
} from '../services/metevo/invoiceRelay';
import {
  INVOICE_REQUEST_TTL_MS,
  createNostrInvoiceRelay,
  getInvoiceService,
  isNostrTransport,
} from '../services/metevo/nostr/invoiceService';
import type { OutgoingResume } from '../services/metevo/nostr/resumeOutgoing';
import { REQUEST_SAFETY_MARGIN_MS, isInvoicePayableAt } from '../utils/invoiceRequestLifetime';
import { findContactByName, isValidNodePubkey } from '../services/metevo/contacts';
import { PaymentValidationError, describeInvoiceMismatch } from '../services/metevo/paymentGuard';
import { recordSettledPayment } from '../services/metevo/paymentJournal';
import { recordWhenSettled, startSettlementTracking } from '../services/metevo/settlementRecorder';
import { ReviewedPayment } from '../services/metevo/wallet-gateway';
import { loadRelayClient } from '../services/metevo/relayClient';
import { PaymentVoiceIntent } from '../services/metevo/paymentIntent';
import { SubmittedPayment } from '../services/metevo/wallet-gateway';
import {
  NOT_AUTHORIZED_NOTE,
  lowBalanceWarning,
  paymentMessage,
  type PaymentMessageContext,
} from '../services/metevo/paymentMessages';
import { playTacton } from '../services/metevo/tacton';
import { canCancelPaymentStage } from '../utils/backActionStack';
import { safeWatchPayment } from '../utils/homePanel';
import { announceForAccessibility, speakEnglish } from '../utils/speaker';
import { useTransferWatcher } from './useTransferWatcher';
import { useWalletSession } from './useWalletSession';

/**
 * Remote (LSP-relayed) payment flow stages: the intent becomes a relayed
 * invoice request, the user reviews and authorizes it with a biometric
 * prompt (device-credential fallback), the payment is submitted exactly
 * once, and the transfer watcher owns the settlement outcome.
 */
export type PaymentFlowStage =
  | 'idle'
  | 'requesting'
  | 'review'
  | 'authorizing'
  | 'submitting'
  | 'watching'
  | 'settled'
  | 'failed'
  | 'unknown'
  | 'error';

export interface PaymentFlowProposal {
  recipient: string;
  asset: string;
  amount: number;
  invoice: string;
  requestId: string;
  /** What the user reviewed; the gateway refuses a mismatching invoice. */
  expected: ReviewedPayment;
  /** Known before sending, so the history entry survives a closed app. */
  paymentHash?: string | null;
}

const UNKNOWN_RECHECK_INTERVAL_MS = 10_000;

/** A rejected Nostr request must reach a final state, or it would be offered again on every launch. */
function closeRejectedRequest(requestId: string, outcome: 'failed' | 'expired'): void {
  if (!isNostrTransport()) {
    return;
  }
  const service = getInvoiceService();
  void (outcome === 'expired' ? service.expireRequest(requestId) : service.markFailed(requestId));
}

interface InvoiceRound {
  recipient: string;
  asset: string;
  amount: number;
  recipientPubkey: string;
  requestId: string;
  /** Unix seconds: an invoice created earlier was not made for this request. */
  notBeforeSec: number;
  invoice: string;
}

/** Relay answer polling: the recipient has up to 90 s to confirm the
 * request and create the invoice on their own node. */
const RELAY_POLL_INTERVAL_MS = 1_500;
const RELAY_ANSWER_TIMEOUT_MS = 90_000;
/** Phone clocks drift; an invoice made this long before the request still counts. */
const INVOICE_CLOCK_SKEW_SEC = 120;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The spoken name never leaves the phone: the relay only accepts a node
 * pubkey, and the contact book is the only name -> node mapping. Mock mode
 * has no server, so the label stays local.
 */
async function resolveRecipientPubkey(recipient: string): Promise<string | null> {
  if (ENV.EXPO_PUBLIC_WALLET_MODE === 'mock') {
    return recipient.trim();
  }
  const contact = await findContactByName(recipient);
  if (contact === null || !isValidNodePubkey(contact.nodePubkey)) {
    return null;
  }
  return contact.nodePubkey;
}

/** Every path that learns a send settled journals it the same way; a
 * journal write failure never changes what the screen shows. */
function journalSettledSend(proposal: PaymentFlowProposal, hash: string, walletKey: string): void {
  void recordSettledPayment({
    paymentKey: `${ENV.EXPO_PUBLIC_WALLET_MODE}:${walletKey}:sent:${hash.toLowerCase()}`,
    direction: 'sent',
    amountUsdm: proposal.amount,
    counterparty: proposal.recipient,
    channel: 'remote',
    demo: ENV.EXPO_PUBLIC_WALLET_MODE === 'mock',
  });
}

/** Nostr only: tells the payee the payment landed; a failure never touches the payment result. */
function receiptForSettledSend(requestId: string, paymentHash: string): void {
  if (isNostrTransport()) {
    void getInvoiceService().markPaidAndSendReceipt(requestId, paymentHash);
  }
}

export function usePaymentFlow() {
  const { submitPayment, checkPayment, decodeInvoice, refreshWallet, wallet } = useWalletSession();
  const watcher = useTransferWatcher();
  const [stage, setStage] = useState<PaymentFlowStage>('idle');
  const [proposal, setProposal] = useState<PaymentFlowProposal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const relayRef = useRef<InvoiceRelay | null>(null);
  const mountedRef = useRef(true);
  const stageRef = useRef<PaymentFlowStage>('idle');
  const [balanceWarning, setBalanceWarning] = useState<string | null>(null);
  const contextRef = useRef<PaymentMessageContext>({
    recipient: '',
    amount: 0,
    canCheckStatus: false,
  });
  /** The submitted payment's hash: "Check status" asks about this payment
   * only, it never sends a new one. */
  const paymentHashRef = useRef<string | null>(null);
  const checkingRef = useRef(false);
  /** A resumed payment asks the node once right away instead of waiting for the first interval. */
  const resumeCheckPendingRef = useRef(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const paymentWalletRef = useRef('');
  /** Bumped by cancel: a request loop from an abandoned attempt stops and
   * never reopens an old proposal. */
  const requestRunRef = useRef(0);
  /** The relayed request the payer is waiting on; cleared once it is answered or abandoned. */
  const waitingRequestRef = useRef<{ requestId: string; relay: InvoiceRelay } | null>(null);
  /** The balance refreshes while a card is open (settlement, polling). Read
   * through a ref so a new value never recreates `start`: the card's effect
   * would re-run it and ask the recipient for a second invoice. */
  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const enterStage = useCallback((next: PaymentFlowStage) => {
    stageRef.current = next;
    if (mountedRef.current) {
      setStage(next);
    }
    const spoken = paymentMessage(next, contextRef.current).spoken;
    if (spoken !== null && mountedRef.current) {
      speakEnglish(spoken);
      announceForAccessibility(spoken);
    }
  }, []);

  /** The flow cannot go on: shown and read out loud, nothing was paid. */
  const failWith = useCallback(
    (note: string) => {
      enterStage('error');
      setNote(note);
      playTacton('error');
      speakEnglish(note);
      announceForAccessibility(note);
    },
    [enterStage],
  );

  const abandonWaitingRequest = useCallback((reason: 'expired' | 'declined') => {
    const waiting = waitingRequestRef.current;
    waitingRequestRef.current = null;
    if (waiting !== null) {
      void waiting.relay.abandonRequest?.(waiting.requestId, reason)?.catch(() => undefined);
    }
  }, []);

  /** Back to review without repeating its spoken line: only the reason is read. */
  const backToReview = useCallback((note: string) => {
    stageRef.current = 'review';
    if (mountedRef.current) {
      setStage('review');
      setNote(note);
    }
    playTacton('error');
    speakEnglish(note);
    announceForAccessibility(note);
  }, []);

  const ensureRelay = useCallback(async (): Promise<InvoiceRelay> => {
    if (relayRef.current !== null) {
      return relayRef.current;
    }
    if (ENV.EXPO_PUBLIC_WALLET_MODE === 'mock') {
      // The in-process stand-in plays the recipient's node: it answers a
      // demo invoice on the first poll without any LSP server.
      relayRef.current = createMockInvoiceRelay({
        createInvoice: async ({ recipient, amountUsd }) =>
          `lntb1metevomock${amountUsd}usdmto${recipient.length}charsdemo`,
      });
      return relayRef.current;
    }
    relayRef.current = isNostrTransport()
      ? createNostrInvoiceRelay()
      : createLspInvoiceRelay(await loadRelayClient());
    return relayRef.current;
  }, []);

  /** The same decode and paymentGuard checks guard every invoice before Confirm shows, fresh or resumed. */
  const reviewInvoice = useCallback(
    async (
      round: InvoiceRound,
      abandoned: () => boolean,
    ): Promise<void> => {
      const mock = ENV.EXPO_PUBLIC_WALLET_MODE === 'mock';
      const expected: ReviewedPayment = {
        // In mock mode the "recipient" is a label, not a node.
        payeePubkey: mock ? null : round.recipientPubkey,
        assetAmountBaseUnits: wholeToBaseUnits(round.amount),
        ...(mock ? {} : { notBeforeSec: round.notBeforeSec }),
      };
      let paymentHash: string | null = null;
      if (!mock) {
        const decoded = await decodeInvoice(round.invoice).catch(() => null);
        paymentHash = decoded?.paymentHash ?? null;
        if (abandoned()) return;
        if (decoded === null || describeInvoiceMismatch(decoded, expected, ASSET.assetId) !== null) {
          closeRejectedRequest(round.requestId, 'failed');
          failWith('The answer was not a valid invoice for this request. Nothing was paid.');
          return;
        }
        if (!isInvoicePayableAt(decoded, Date.now())) {
          closeRejectedRequest(round.requestId, 'expired');
          failWith('The invoice expired before you could pay it. Nothing was paid.');
          return;
        }
      }
      setProposal({
        recipient: round.recipient,
        asset: round.asset,
        amount: round.amount,
        invoice: round.invoice,
        requestId: round.requestId,
        expected,
        paymentHash,
      });
      const warning = lowBalanceWarning(round.amount, walletRef.current?.balanceUsdmBaseUnits ?? null);
      contextRef.current = { ...contextRef.current, balanceWarning: warning };
      setBalanceWarning(warning);
      enterStage('review');
    },
    [decodeInvoice, enterStage, failWith],
  );

  /** Polls one request until its answer, then hands the invoice to review. */
  const awaitAnswer = useCallback(
    async (
      round: Omit<InvoiceRound, 'invoice'>,
      relay: InvoiceRelay,
      deadline: number,
      abandoned: () => boolean,
    ): Promise<void> => {
      waitingRequestRef.current = { requestId: round.requestId, relay };
      while (Date.now() < deadline) {
        const answer = await relay.pollResponse(round.requestId);
        if (abandoned()) return;
        if (answer.status === 'delivered') {
          waitingRequestRef.current = null;
          await reviewInvoice({ ...round, invoice: answer.invoice }, abandoned);
          return;
        }
        if (answer.status === 'declined') {
          waitingRequestRef.current = null;
          failWith(`${round.recipient} declined the request.`);
          return;
        }
        if (answer.status === 'expired') {
          abandonWaitingRequest('expired');
          failWith('The request expired before the invoice arrived.');
          return;
        }
        await sleep(RELAY_POLL_INTERVAL_MS);
        if (abandoned()) return;
      }
      abandonWaitingRequest('expired');
      failWith('The recipient did not answer in time. Try again.');
    },
    [abandonWaitingRequest, failWith, reviewInvoice],
  );

  const start = useCallback(
    async (intent: PaymentVoiceIntent) => {
      contextRef.current = {
        recipient: intent.recipient,
        amount: intent.amount,
        canCheckStatus: false,
      };
      setBalanceWarning(null);
      paymentHashRef.current = null;
      const run = ++requestRunRef.current;
      const abandoned = () => run !== requestRunRef.current || !mountedRef.current;
      enterStage('requesting');
      setNote(null);
      try {
        const recipientPubkey = await resolveRecipientPubkey(intent.recipient);
        if (abandoned()) return;
        if (recipientPubkey === null) {
          failWith(
            `No contact named ${intent.recipient}. Add their node pubkey in Contacts first.`,
          );
          return;
        }
        const relay = await ensureRelay();
        const notBeforeSec = Math.floor(Date.now() / 1000) - INVOICE_CLOCK_SKEW_SEC;
        const request = await relay.requestInvoice({
          recipientPubkey,
          senderPubkey: wallet?.nodePubkey ?? null,
          assetId: ASSET.assetId,
          amountUsd: intent.amount,
        });
        if (abandoned()) return;
        await awaitAnswer(
          {
            recipient: intent.recipient,
            asset: intent.asset,
            amount: intent.amount,
            recipientPubkey,
            requestId: request.requestId,
            notBeforeSec,
          },
          relay,
          Date.now() + RELAY_ANSWER_TIMEOUT_MS,
          abandoned,
        );
      } catch (cause) {
        if (abandoned()) return;
        console.log(
          '[metevo] invoice relay failed:',
          cause instanceof Error ? cause.message : 'unknown',
        );
        abandonWaitingRequest('expired');
        failWith('The invoice request failed. Try again.');
      }
    },
    [abandonWaitingRequest, awaitAnswer, ensureRelay, enterStage, failWith, wallet?.nodePubkey],
  );

  /**
   * Reopens an outgoing Nostr request after the app was killed. It never
   * creates a request and never submits: review still needs the user's
   * Confirm, and a payment that was already submitted is only checked.
   */
  const resume = useCallback(
    async (target: OutgoingResume) => {
      contextRef.current = {
        recipient: target.recipient,
        amount: target.amountUsd,
        canCheckStatus: false,
      };
      setBalanceWarning(null);
      paymentHashRef.current = null;
      const run = ++requestRunRef.current;
      const abandoned = () => run !== requestRunRef.current || !mountedRef.current;
      enterStage('requesting');
      setNote(null);
      const round = {
        recipient: target.recipient,
        asset: ASSET.ticker,
        amount: target.amountUsd,
        recipientPubkey: target.recipientNodePubkey,
        requestId: target.requestId,
        // The request was sent one TTL before it expires.
        notBeforeSec: Math.floor((target.expiresAt - INVOICE_REQUEST_TTL_MS) / 1000) - INVOICE_CLOCK_SKEW_SEC,
      };
      try {
        if (target.kind === 'waiting') {
          const relay = await ensureRelay();
          await awaitAnswer(round, relay, target.expiresAt - REQUEST_SAFETY_MARGIN_MS, abandoned);
          return;
        }
        if (target.invoice === null) {
          closeRejectedRequest(target.requestId, 'failed');
          failWith('This payment can no longer be resumed. Nothing was paid.');
          return;
        }
        if (target.kind === 'review') {
          await reviewInvoice({ ...round, invoice: target.invoice }, abandoned);
          return;
        }
        const decoded = await decodeInvoice(target.invoice).catch(() => null);
        if (abandoned()) return;
        const paymentHash = target.paymentHash ?? decoded?.paymentHash ?? null;
        setProposal({
          ...round,
          invoice: target.invoice,
          expected: {
            payeePubkey: target.recipientNodePubkey,
            assetAmountBaseUnits: wholeToBaseUnits(target.amountUsd),
          },
          paymentHash,
        });
        paymentWalletRef.current = walletRef.current?.nodePubkey ?? 'unavailable';
        paymentHashRef.current = paymentHash;
        contextRef.current = { ...contextRef.current, canCheckStatus: paymentHash !== null };
        resumeCheckPendingRef.current = paymentHash !== null;
        enterStage('unknown');
      } catch (cause) {
        if (abandoned()) return;
        console.log('[metevo] resume failed:', cause instanceof Error ? cause.message : 'unknown');
        failWith('This payment could not be resumed. Nothing was resent.');
      }
    },
    [awaitAnswer, decodeInvoice, ensureRelay, enterStage, failWith, reviewInvoice],
  );

  const confirm = useCallback(async () => {
    if (proposal === null || stageRef.current !== 'review') {
      return;
    }
    // Claim the authorizing stage before the first await so Back / cancel
    // cannot unmount the card during the dynamic import or device-lock check
    // while confirm() still proceeds to submitPayment().
    enterStage('authorizing');
    setNote(null);
    const { authenticateToAccessSecrets, hasDeviceLock } = await import(
      '../services/metevo/secure-store'
    );
    const available = walletRef.current?.balanceUsdmBaseUnits ?? null;
    if (
      available !== null &&
      proposal.expected !== undefined &&
      proposal.expected.assetAmountBaseUnits > available
    ) {
      failWith(`Not enough ${ASSET.displayLabel} for this payment. Nothing was submitted.`);
      return;
    }
    // A device without any screen lock cannot show the prompt: on a dev
    // regtest build the tap on "Confirm payment" is the user's confirmation.
    const deviceLocked = await hasDeviceLock().catch(() => true);
    if (deviceLocked) {
      try {
        // Design payment.confirm: the biometric prompt names this exact
        // payment; DEVICE_CREDENTIAL is the enrolled fallback.
        await authenticateToAccessSecrets(
          `Confirm sending ${proposal.amount} ${ASSET.displayLabel} to ${proposal.recipient}`,
        );
      } catch {
        // Cancelled or failed authorization: nothing was submitted, review
        // stays reachable.
        backToReview(NOT_AUTHORIZED_NOTE);
        return;
      }
    }
    enterStage('submitting');
    const historyEntry = {
      direction: 'sent' as const,
      amountUsdm: proposal.amount,
      counterparty: proposal.recipient,
      channel: 'remote' as const,
    };
    const walletKey = walletRef.current?.nodePubkey ?? 'unavailable';
    if (proposal.paymentHash) {
      await startSettlementTracking({
        paymentHash: proposal.paymentHash,
        walletKey,
        check: checkPayment,
        entry: historyEntry,
      });
    }
    if (isNostrTransport()) {
      try {
        await getInvoiceService().markPaying(proposal.requestId);
      } catch {
        failWith('Could not record this payment attempt. Nothing was sent.');
        return;
      }
    }
    let submitted: SubmittedPayment;
    try {
      submitted = await submitPayment({
        invoice: proposal.invoice,
        expected: proposal.expected,
      });
    } catch (cause) {
      console.log(
        '[metevo] payment submission failed:',
        cause instanceof Error ? cause.name : 'unknown',
      );
      if (cause instanceof PaymentValidationError) {
        // The node refused the invoice before sending anything.
        if (isNostrTransport()) {
          void getInvoiceService().markFailed(proposal.requestId);
        }
        failWith('The invoice does not match what you reviewed. Nothing was paid.');
        return;
      }
      // Submission may or may not have reached the node; the honest stage
      // is unknown - never an automatic resend.
      enterStage('unknown');
      return;
    }
    if (submitted.paymentHash !== null && !proposal.paymentHash) {
      void recordWhenSettled({
        paymentHash: submitted.paymentHash,
        walletKey,
        check: checkPayment,
        entry: historyEntry,
      });
    }
    // A Lightning payment never appears in the on-chain transfer list, so
    // watch its payment hash; the transfer watcher is for on-chain sends.
    if (submitted.paymentHash === null) {
      // No hash to follow: never fall back to the on-chain watcher, which
      // could report an unrelated transfer as this payment.
      enterStage('unknown');
      return;
    }
    paymentWalletRef.current = walletRef.current?.nodePubkey ?? 'unavailable';
    paymentHashRef.current = submitted.paymentHash;
    contextRef.current = { ...contextRef.current, canCheckStatus: true };
    enterStage('watching');
    const result = await safeWatchPayment(() => watcher.watchPayment(submitted.paymentHash!));
    if (result.status === 'settled') {
      journalSettledSend(proposal, submitted.paymentHash, paymentWalletRef.current);
      receiptForSettledSend(proposal.requestId, submitted.paymentHash);
      void refreshWallet?.().catch(() => undefined);
      enterStage('settled');
    } else if (result.status === 'failed') {
      if (isNostrTransport()) {
        void getInvoiceService().markFailed(proposal.requestId);
      }
      enterStage('failed');
    } else {
      enterStage('unknown');
    }
  }, [backToReview, enterStage, failWith, proposal, refreshWallet, submitPayment, watcher]);

  /** Asks the node about the already-submitted payment; never resends. */
  const checkStatus = useCallback(async () => {
    const hash = paymentHashRef.current;
    if (checkingRef.current || stageRef.current !== 'unknown' || hash === null) {
      return;
    }
    checkingRef.current = true;
    setCheckingStatus(true);
    setNote(null);
    try {
      const status = await checkPayment(hash);
      if (status === 'settled') {
        if (proposal !== null) {
          journalSettledSend(proposal, hash, paymentWalletRef.current);
          receiptForSettledSend(proposal.requestId, hash);
        } else {
          console.warn('[metevo][journal] missing-proposal');
        }
        void refreshWallet?.().catch(() => undefined);
        if (mountedRef.current && stageRef.current === 'unknown') {
          enterStage('settled');
        }
        return;
      }
      if (status === 'failed') {
        if (proposal !== null && isNostrTransport()) {
          void getInvoiceService().markFailed(proposal.requestId);
        }
        if (mountedRef.current && stageRef.current === 'unknown') {
          enterStage('failed');
        }
        return;
      }
    } catch {
      // The node is unreachable: the outcome is still unknown.
    } finally {
      checkingRef.current = false;
      if (mountedRef.current) {
        setCheckingStatus(false);
      }
    }
    if (mountedRef.current && stageRef.current === 'unknown') {
      setNote('Still not confirmed. Do not pay again. Check again in a minute.');
    }
  }, [checkPayment, enterStage, proposal, refreshWallet]);

  // The "not sure" card follows the payment by itself; the button stays for
  // people who want an answer now.
  useEffect(() => {
    if (stage !== 'unknown' || paymentHashRef.current === null) {
      return undefined;
    }
    const timer = setInterval(() => void checkStatus(), UNKNOWN_RECHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [stage, checkStatus]);

  useEffect(() => {
    if (stage === 'unknown' && proposal !== null && resumeCheckPendingRef.current) {
      resumeCheckPendingRef.current = false;
      void checkStatus();
    }
  }, [stage, proposal, checkStatus]);

  const cancel = useCallback(() => {
    if (!canCancelPaymentStage(stageRef.current)) {
      // An authorizing or submitted payment is never silently discarded;
      // the authorization or watcher keeps running to its outcome.
      return;
    }
    if (stageRef.current === 'requesting') {
      abandonWaitingRequest('declined');
    }
    requestRunRef.current += 1;
    enterStage('idle');
    setProposal(null);
    setNote(null);
  }, [abandonWaitingRequest, enterStage]);

  return useMemo(
    () => ({
      stage,
      proposal,
      note,
      balanceWarning,
      watcher,
      start,
      resume,
      confirm,
      cancel,
      checkStatus,
      checkingStatus,
      canCheckStatus: stage === 'unknown' && paymentHashRef.current !== null,
    }),
    [stage, proposal, note, balanceWarning, watcher, start, resume, confirm, cancel, checkStatus, checkingStatus],
  );
}
