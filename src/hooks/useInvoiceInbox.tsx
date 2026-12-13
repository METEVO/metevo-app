import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { findContactByPubkey } from '../services/metevo/contacts';
import {
  MetevoInvoiceInboxEntry,
  MetevoLspError,
} from '../services/metevo/lsp-api';
import { createLspInvoiceInbox } from '../services/metevo/invoiceRelay';
import { createNostrInvoiceInbox, getInvoiceService, isNostrTransport } from '../services/metevo/nostr/invoiceService';
import type { InvoiceInbox } from '../services/metevo/nostr/types';
import { loadRelayClient, relayAvailable } from '../services/metevo/relayClient';
import { dismissInboxRequest } from '../utils/backActionStack';
import { reconcilePending } from '../utils/invoiceRequestLifetime';

/**
 * The recipient's side of the invoice relay: while the wallet is open, the
 * app polls the LSP for invoice requests addressed to this node, so a payer
 * can ask for an invoice and the recipient decides whether to create it.
 *
 * The request carries no money and no invoice: nothing happens until the
 * recipient accepts and its own node creates the invoice.
 */

export interface InvoiceInboxRequest extends MetevoInvoiceInboxEntry {
  /** Contact name for the requesting node, when the recipient saved it. */
  senderName: string | null;
}

interface InvoiceInboxState {
  /** Oldest unanswered request, or null. */
  pending: InvoiceInboxRequest | null;
  /** Set when the relay cannot be reached; the card shows it as attention. */
  error: string | null;
  accept(requestId: string, invoice: string, paymentHash: string | null): Promise<void>;
  decline(): Promise<void>;
  /** The request that left the inbox (expired or withdrawn by the payer) while its card was open. */
  closedRequestId: string | null;
  /** Whether the request can still be answered; asked right before the node creates an invoice. */
  isOpen(requestId: string, expiresAt: number): Promise<boolean>;
  /** Marks the request the card is answering, so a poll never swaps it out underneath. */
  setBusyRequest(requestId: string | null): void;
  /** Stops showing the given request (or the current one when omitted). */
  dismiss(requestId?: string): void;
}

const InvoiceInboxContext = createContext<InvoiceInboxState | null>(null);

/** Picked per call, so the LSP path keeps loading its client exactly as before. */
async function resolveInvoiceInbox(): Promise<InvoiceInbox> {
  return isNostrTransport()
    ? createNostrInvoiceInbox()
    : createLspInvoiceInbox(await loadRelayClient());
}

/** Recipient inbox poll: short enough to feel immediate, cheap on a LAN. */
const INBOX_POLL_INTERVAL_MS = 3_000;

export function InvoiceInboxProvider({
  nodePubkey,
  enabled,
  children,
}: {
  nodePubkey: string | null;
  enabled: boolean;
  children: ReactNode;
}) {
  const [pending, setPending] = useState<InvoiceInboxRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closedRequestId, setClosedRequestId] = useState<string | null>(null);
  const handledRef = useRef<Set<string>>(new Set());
  const busyRequestRef = useRef<string | null>(null);
  const pendingRef = useRef<InvoiceInboxRequest | null>(null);
  pendingRef.current = pending;

  // shortcut: in-app polling only, so a request arrives while the app is
  // open; add expo-notifications and a foreground service when wake-ups are
  // needed in the demo.
  useEffect(() => {
    setPending(null);
    setError(null);
    if (!enabled || nodePubkey === null || !(isNostrTransport() || relayAvailable())) {
      return undefined;
    }
    let cancelled = false;

    const tick = async () => {
      // Android throttles background timers; do not spend a request there.
      if (cancelled || AppState.currentState !== 'active') {
        return;
      }
      try {
        if (isNostrTransport()) {
          getInvoiceService().refresh();
        }
        const inbox = await (await resolveInvoiceInbox()).list(nodePubkey);
        if (cancelled) {
          return;
        }
        const next = inbox.find((entry) => !handledRef.current.has(entry.requestId)) ?? null;
        const listedIds = inbox.map((entry) => entry.requestId);
        const shown = pendingRef.current;
        if (next === null) {
          const { pending: kept, closedRequestId: closed } = reconcilePending(
            shown,
            listedIds,
            busyRequestRef.current,
            null,
          );
          if (closed !== null) {
            handledRef.current.add(closed);
            setClosedRequestId(closed);
          }
          setPending(kept);
          setError(null);
          return;
        }
        const sender =
          next.senderPubkey === null
            ? null
            : await findContactByPubkey(next.senderPubkey).catch(() => null);
        if (cancelled) {
          return;
        }
        // Never swap the card under the user's finger: keep the request that
        // is already on screen while the relay still lists it or it is being answered.
        const reconciled = reconcilePending(
          pendingRef.current,
          listedIds,
          busyRequestRef.current,
          { ...next, senderName: sender?.name ?? null },
        );
        if (reconciled.closedRequestId !== null) {
          handledRef.current.add(reconciled.closedRequestId);
          setClosedRequestId(reconciled.closedRequestId);
        }
        setPending(reconciled.pending);
        setError(null);
      } catch (cause) {
        if (!cancelled) {
          console.log(
            '[metevo] invoice inbox poll failed:',
            cause instanceof Error ? cause.message : 'unknown',
          );
          setError('Could not reach the payment relay.');
        }
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), INBOX_POLL_INTERVAL_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void tick();
      }
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      subscription.remove();
    };
  }, [enabled, nodePubkey]);

  const accept = useCallback(
    async (requestId: string, invoice: string, paymentHash: string | null) => {
      if (nodePubkey === null) {
        throw new Error('the wallet is not connected');
      }
      // Answer the request the card was rendered for, never whichever
      // request happens to be pending now.
      await (
        await resolveInvoiceInbox()
      ).answer({
        requestId,
        recipientPubkey: nodePubkey,
        invoice,
        paymentHash,
        declined: false,
      });
      handledRef.current.add(requestId);
      setPending((current) => (current?.requestId === requestId ? null : current));
      setError(null);
    },
    [nodePubkey],
  );

  const decline = useCallback(async () => {
    if (pending === null || nodePubkey === null) {
      return;
    }
    await (
      await resolveInvoiceInbox()
    ).answer({
      requestId: pending.requestId,
      recipientPubkey: nodePubkey,
      invoice: null,
      paymentHash: null,
      declined: true,
    });
    handledRef.current.add(pending.requestId);
    setPending(null);
    setError(null);
  }, [pending, nodePubkey]);

  const isOpen = useCallback(
    async (requestId: string, expiresAt: number) =>
      (await resolveInvoiceInbox()).isRequestOpen(requestId, expiresAt),
    [],
  );

  const setBusyRequest = useCallback((requestId: string | null) => {
    busyRequestRef.current = requestId;
  }, []);

  const dismiss = useCallback((requestId?: string) => {
    setPending((current) => dismissInboxRequest(current, handledRef.current, requestId));
  }, []);

  const value = useMemo(
    () => ({ pending, error, closedRequestId, isOpen, setBusyRequest, accept, decline, dismiss }),
    [pending, error, closedRequestId, isOpen, setBusyRequest, accept, decline, dismiss],
  );

  return (
    <InvoiceInboxContext.Provider value={value}>{children}</InvoiceInboxContext.Provider>
  );
}

export function useInvoiceInbox(): InvoiceInboxState {
  const state = useContext(InvoiceInboxContext);
  if (state === null) {
    throw new Error('useInvoiceInbox requires InvoiceInboxProvider');
  }
  return state;
}

/** User-facing copy for a failed answer (the card owns the attention state). */
export function relayErrorMessage(cause: unknown): string {
  if (cause instanceof MetevoLspError) {
    if (cause.status === 409) {
      return 'This request was already answered or has expired.';
    }
    if (cause.status === 404) {
      return 'This request is no longer available.';
    }
    if (cause.status === 401 || cause.status === 403) {
      return 'The payment relay rejected this device.';
    }
  }
  return 'The invoice could not be sent. Try again.';
}
