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

import { ENV } from '../config/env';
import { ThemeMode, useThemePreference } from '../design/ThemeContext';
import {
  PaymentNetworkStatus,
  PaymentProposal,
  SubmittedPayment,
  WalletSessionGateway,
  WalletSessionSnapshot,
  createWalletSessionGateway,
} from '../services/metevo/wallet-gateway';
import type { TransferInfo } from '../services/metevo/transferWatcher';
import type { DecodedInvoiceView } from '../services/metevo/paymentGuard';
import { describeWalletError } from '../utils/walletErrors';

/**
 * The app is one fixed flow: it opens straight into the home shell with the
 * English voice agent, and the wallet (EXPO_PUBLIC_WALLET_MODE, the Docker
 * regtest node in remote mode) connects automatically on mount. There is no
 * sign-in and no onboarding: an existing seed opens, or the wdk runtime
 * creates one silently behind the device lock.
 */

/** The session language is fixed: the voice agent runs English models. */
export type UiLanguage = 'english';

export type UiTheme = ThemeMode;

export type NodeConnection = 'online' | 'offline';

export interface WalletSession {
  language: UiLanguage;
  theme: UiTheme;
  errorMessage: string | null;
  /** True when another phone holds this wallet's backup fence. */
  activeElsewhere: boolean;
  /** True from mount until the first wallet open attempt settles. */
  connecting: boolean;
  /** Last known snapshot; kept while the node is offline. */
  wallet: WalletSessionSnapshot | null;
  /** 'offline' after a failed refresh, until the next one succeeds. */
  connection: NodeConnection;
  /** Connects (or reconnects) the wallet; safe to call again after a failure. */
  openWallet(): Promise<void>;
  /** Uses the wallet on this phone after the owner confirmed it; the other
   * phone stops working with it. */
  takeOverWallet(): Promise<void>;
  refreshWallet(): Promise<void>;
  /** Submit the current proposal exactly once (design payment.confirm). */
  submitPayment(proposal: PaymentProposal): Promise<SubmittedPayment>;
  /** Query an existing payment; never creates a replacement (payment.check). */
  checkPayment(paymentHash: string): Promise<PaymentNetworkStatus>;
  /** Decode an invoice without paying it; null when the runtime cannot. */
  decodeInvoice(invoice: string): Promise<DecodedInvoiceView | null>;
  /** Advance the transfer state machine; polled by the settlement watcher. */
  refreshTransfers(): Promise<TransferInfo[]>;
  /** Creates the receiver's USDm invoice (blind when the amount is null). */
  createUsdmInvoice(
    amountBaseUnits: number | null,
    expirySec?: number,
  ): Promise<{ invoice: string; paymentHash: string | null }>;
  createRgbReceiveInvoice(assetId: string, amountBaseUnits: number): Promise<{ invoice: string; recipientId: string }>;
  /** Whether a usable channel exists with this peer (direct route). */
  hasUsableChannelWith(peerPubkey: string): Promise<boolean>;
  /** Opens the LDK peer session (pubkey@host:port) for a direct payment. */
  connectPeer(peerUri: string): Promise<void>;
  /** Taker side of an atomic swap: authorize the exact swapstring on this node. */
  whitelistSwap(swapstring: string): Promise<void>;
}

const WalletSessionContext = createContext<WalletSession | null>(null);

export function WalletSessionProvider({ children }: { children: ReactNode }) {
  const gatewayRef = useRef<WalletSessionGateway | null>(null);
  const { theme } = useThemePreference();

  const [connecting, setConnecting] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeElsewhere, setActiveElsewhere] = useState(false);
  const [wallet, setWallet] = useState<WalletSessionSnapshot | null>(null);
  const [connection, setConnection] = useState<NodeConnection>('online');

  const withGateway = useCallback(
    <T,>(run: (gateway: WalletSessionGateway) => Promise<T>): Promise<T> => {
      gatewayRef.current ??= createWalletSessionGateway();
      return run(gatewayRef.current);
    },
    [],
  );

  const connectWallet = useCallback(
    async (takeOver: boolean) => {
      setErrorMessage(null);
      setActiveElsewhere(false);
      setConnecting(true);
      try {
        const wallets = await withGateway((gateway) => gateway.listWallets());
        // Remote mode always reports its node; the mock runtime starts empty,
        // so a first run creates the demo wallet silently instead of failing.
        const entry =
          wallets[0] ?? (await withGateway((gateway) => gateway.createWallet('Everyday wallet')));
        await withGateway((gateway) => {
          if (takeOver && gateway.takeOverWallet !== undefined) {
            return gateway.takeOverWallet(entry.id, () => undefined);
          }
          return gateway.openWallet(entry.id, () => undefined);
        });
        setWallet(await withGateway((gateway) => gateway.readStatus()));
        setConnection('online');
      } catch (cause) {
        console.log(
          '[metevo] wallet open failed:',
          cause instanceof Error ? cause.name : 'unknown',
          cause instanceof Error ? cause.message : '',
        );
        setErrorMessage(describeWalletError(cause));
        setActiveElsewhere(cause instanceof Error && cause.name === 'WalletVssFenceError');
      } finally {
        setConnecting(false);
      }
    },
    [withGateway],
  );

  const openWallet = useCallback(() => connectWallet(false), [connectWallet]);
  const takeOverWallet = useCallback(() => connectWallet(true), [connectWallet]);

  // The wallet connects by itself: no sign-in, no wallet picker.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) {
      return;
    }
    openedRef.current = true;
    void openWallet();
  }, [openWallet]);

  const refreshWallet = useCallback(async () => {
    try {
      setWallet(await withGateway((gateway) => gateway.readStatus()));
      setConnection('online');
    } catch (cause) {
      console.log(
        '[metevo] wallet refresh failed:',
        cause instanceof Error ? cause.name : 'unknown',
      );
      setConnection('offline');
    }
  }, [withGateway]);

  const submitPayment = useCallback(
    (proposal: PaymentProposal) =>
      withGateway((gateway) => gateway.submitPayment(proposal)),
    [withGateway],
  );

  const checkPayment = useCallback(
    (paymentHash: string) =>
      withGateway((gateway) => gateway.checkPayment(paymentHash)),
    [withGateway],
  );

  const decodeInvoice = useCallback(
    (invoice: string): Promise<DecodedInvoiceView | null> =>
      withGateway((gateway) =>
        gateway.decodeInvoice === undefined
          ? Promise.resolve(null)
          : gateway.decodeInvoice(invoice),
      ),
    [withGateway],
  );

  const refreshTransfers = useCallback(
    () => withGateway((gateway) => gateway.refreshTransfers()),
    [withGateway],
  );

  const createUsdmInvoice = useCallback(
    (amountBaseUnits: number | null, expirySec?: number) =>
      withGateway((gateway) => gateway.createUsdmInvoice(amountBaseUnits, expirySec)),
    [withGateway],
  );

  const createRgbReceiveInvoice = useCallback(
    (assetId: string, amountBaseUnits: number) =>
      withGateway((gateway) => gateway.createRgbReceiveInvoice(assetId, amountBaseUnits)),
    [withGateway],
  );

  const hasUsableChannelWith = useCallback(
    (peerPubkey: string) =>
      withGateway((gateway) => gateway.hasUsableChannelWith(peerPubkey)),
    [withGateway],
  );

  const connectPeer = useCallback(
    (peerUri: string) => withGateway((gateway) => gateway.connectPeer(peerUri)),
    [withGateway],
  );

  const whitelistSwap = useCallback(
    async (swapstring: string) => {
      const gateway = gatewayRef.current ?? (gatewayRef.current = createWalletSessionGateway());
      if (gateway.whitelistSwap === undefined) {
        throw new Error('this wallet cannot authorize a swap');
      }
      await gateway.whitelistSwap(swapstring);
    },
    [],
  );

  const session = useMemo(
    () => ({
      language: 'english' as const,
      theme: theme.mode,
      errorMessage,
      activeElsewhere,
      connecting,
      wallet,
      connection,
      openWallet,
      takeOverWallet,
      refreshWallet,
      submitPayment,
      checkPayment,
      decodeInvoice,
      refreshTransfers,
      createUsdmInvoice,
      createRgbReceiveInvoice,
      hasUsableChannelWith,
      connectPeer,
      whitelistSwap,
    }),
    [
      theme,
      errorMessage,
      activeElsewhere,
      connecting,
      wallet,
      connection,
      openWallet,
      takeOverWallet,
      refreshWallet,
      submitPayment,
      checkPayment,
      decodeInvoice,
      refreshTransfers,
      createUsdmInvoice,
      createRgbReceiveInvoice,
      hasUsableChannelWith,
      connectPeer,
      whitelistSwap,
    ],
  );

  const recoverySessionRef = useRef(session);
  recoverySessionRef.current = session;
  const recoveryNode = wallet?.nodePubkey ?? null;
  useEffect(() => {
    if (!recoveryNode || connection !== 'online' || ENV.EXPO_PUBLIC_WALLET_MODE === 'mock') return undefined;
    let disposed = false;
    let running = false;
    const recover = async () => {
      if (running || disposed) return;
      running = true;
      try {
        const { purchaseRuntime, resumePurchaseOrders } = await import('../services/swap/purchaseRuntime');
        if (disposed) return;
        const runtime = purchaseRuntime(() => recoverySessionRef.current, recoveryNode);
        await resumePurchaseOrders(runtime);
      } catch { /* Orders remain durable; the purchase card exposes retry. */ }
      finally { running = false; }
    };
    void recover();
    const timer = setInterval(() => { void recover(); }, 30_000);
    return () => { disposed = true; clearInterval(timer); };
  }, [recoveryNode, connection]);

  return (
    <WalletSessionContext.Provider value={session}>
      {children}
    </WalletSessionContext.Provider>
  );
}

/** The app's single wallet session (provider-scoped). */
export function useWalletSession(): WalletSession {
  const session = useContext(WalletSessionContext);
  if (session === null) {
    throw new Error('useWalletSession requires WalletSessionProvider');
  }
  return session;
}
