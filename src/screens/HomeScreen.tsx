import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { BalancesCard } from '../components/BalancesCard';
import { AttentionSignalProvider, useAttentionActive } from '../components/AttentionSignal';
import { DynamicFrame } from '../components/DynamicFrame';
import { HistorySpendingLinks } from '../components/HistorySpendingLinks';
import { RecordingControls } from '../components/RecordingControls';
import { StatusHeader } from '../components/StatusHeader';
import { TaskPanel } from '../components/TaskPanel';
import { ActionButton } from '../components/ui/ActionButton';
import { layout, scale } from '../components/styles';
import { ASSET } from '../config/asset';
import { ENV } from '../config/env';
import { useTheme, useThemedStyles, type MetevoTheme } from '../design/ThemeContext';
import { designFrameWidth } from '../design/theme';
import { InvoiceInboxProvider, useInvoiceInbox } from '../hooks/useInvoiceInbox';
import { useIntents } from '../hooks/useIntents';
import { BackActionProvider } from '../hooks/useBackAction';
import { useContactImport } from '../hooks/useContactImport';
import { useVoiceAssistant } from '../hooks/useVoiceAssistant';
import { WalletSession, useWalletSession } from '../hooks/useWalletSession';
import { pickHomePanel } from '../utils/homePanel';
import { formatSats, formatUsdmBalance, usdmBaseUnitsToUsd } from '../utils/balanceFormat';
import { archiveRecording } from '../utils/recordingArchive';
import { pendingHomeEvent } from '../utils/pendingHomeEvent';
import { resumePendingSettlements } from '../services/metevo/settlementRecorder';
import { findContactByPubkey } from '../services/metevo/contacts';
import { getInvoiceService, isNostrTransport } from '../services/metevo/nostr/invoiceService';
import { prepareOutgoingResume } from '../services/metevo/nostr/resumeOutgoing';
import type { IntentId } from '../types/intents';

/**
 * Main (only) screen. The app opens straight into the connected home shell:
 * the wallet (the Docker regtest node in remote mode) connects by itself on
 * mount and the hold-to-talk voice agent is ready from the first frame.
 * There is no sign-in and no onboarding; a missing seed is created silently.
 */
export function HomeScreen() {
  const session = useWalletSession();
  // The inbox needs a live node: answering a request creates an invoice.
  const inboxEnabled =
    session.wallet !== null &&
    session.connection === 'online' &&
    session.wallet.channelReady;
  return (
    <InvoiceInboxProvider
      nodePubkey={session.wallet?.nodePubkey ?? null}
      enabled={inboxEnabled}
    >
      <AttentionSignalProvider>
        <HomeShell session={session} />
      </AttentionSignalProvider>
    </InvoiceInboxProvider>
  );
}

/**
 * The connected home shell of the design (HOME-01): profile and audio
 * chips, the wallet state row, the balance box, the fixed task card and
 * the microphone anchored below it. The card holds the idle menu or the
 * active intent panel; the offline and connection states replace the idle
 * menu with the design's attention card, never an open card.
 *
 * A finished recording goes through the on-device QVAC voice agent
 * (Whisper -> Qwen instruction -> intent mapping) and lands as a card with
 * a spoken reply.
 */
function HomeShell({ session }: { session: WalletSession }) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { intent, payload, simulateIntent } = useIntents(null);
  const inbox = useInvoiceInbox();
  const { controller: contactImports, active: contactImport, pendingCount } = useContactImport();
  const openedRequestRef = useRef<string | null>(null);
  const [sendWaiting, setSendWaiting] = useState(false);
  const cardInterruptible =
    (intent !== null && READ_ONLY_CARDS.has(intent)) || (intent === 'send-usdm' && sendWaiting);

  // Debug support: copy each finished recording into the user-chosen
  // archive folder (SAF) so it is retrievable outside the app sandbox.
  const handleRecordingFinished = useCallback((recordingUri: string | null) => {
    if (recordingUri === null) {
      return;
    }
    void archiveRecording(recordingUri).then((archivedUri) => {
      if (archivedUri) {
        console.log('[metevo] recording archived to:', archivedUri);
      }
    });
  }, []);

  const voice = useVoiceAssistant(
    ({ cardId, payload: voicePayload }) => simulateIntent(cardId, voicePayload),
    handleRecordingFinished,
    {
      // The balance answer speaks the live values, not just the template.
      getBalances: () => {
        if (session.wallet === null) {
          return null;
        }
        return {
          usdm: usdmBaseUnitsToUsd(session.wallet.balanceUsdmBaseUnits),
          sats: session.wallet.btcSpendableSat,
        };
      },
    },
  );
  const walletOpen = session.wallet !== null;
  const nodeOffline = session.connection === 'offline';
  const cardAttention = useAttentionActive();
  /** ERR-03: the voice button mirrors every unavailable or failed state. */
  const attention = nodeOffline || session.errorMessage !== null || cardAttention;
  // While attention is shown, the shell's own label wins over a stale
  // spoken answer; a running turn still reports its own progress.
  const statusMessage =
    attention && !voice.recording ? 'Needs attention' : voice.message;
  const statusIsError = !attention && voice.messageIsError;
  const channelProvisioning =
    session.wallet !== null && !nodeOffline && !session.wallet.channelReady;
  const connecting = session.connecting || (walletOpen ? false : !nodeOffline && session.errorMessage === null);
  const { refreshWallet, checkPayment } = session;
  const walletPubkey = session.wallet?.nodePubkey ?? null;
  useEffect(() => {
    if (walletPubkey !== null && !nodeOffline) {
      void resumePendingSettlements(checkPayment);
    }
  }, [walletPubkey, nodeOffline, checkPayment]);

  // One arbiter for incoming invoice requests and shared contacts. Neither
  // an external link nor an inbox poll may replace an active task.
  const walletReady = !connecting && !nodeOffline && !channelProvisioning && session.errorMessage === null;

  // Once per app start: a payment cut short by a killed app reopens on its
  // card, unless the user or an incoming request already took the screen.
  const resumeCheckedRef = useRef(false);
  const currentIntentRef = useRef(intent);
  currentIntentRef.current = intent;
  useEffect(() => {
    if (resumeCheckedRef.current || !walletReady || !isNostrTransport()) {
      return;
    }
    if (intent !== null || voice.phase !== 'idle') {
      return;
    }
    resumeCheckedRef.current = true;
    void prepareOutgoingResume({
      service: getInvoiceService(),
      findContactNameByNodePubkey: async (nodePubkey) => (await findContactByPubkey(nodePubkey))?.name ?? null,
      now: () => Date.now(),
      activeAssetId: ASSET.assetId,
    }).then((payload) => {
      if (payload !== null && currentIntentRef.current === null) {
        simulateIntent('send-usdm', payload);
      }
    });
  }, [walletReady, intent, voice.phase, simulateIntent]);
  useEffect(() => {
    const pending = inbox.pending;
    const next = pendingHomeEvent({
      walletReady,
      cardBusy: intent !== null,
      invoiceCardOpen: intent === 'invoice-request',
      cardInterruptible,
      voiceBusy: voice.phase !== 'idle',
      hasInvoice: pending !== null && openedRequestRef.current !== pending.requestId,
      hasContact: contactImport !== null || pendingCount > 0,
    });
    if (next === 'invoice-request' && pending !== null) {
      openedRequestRef.current = pending.requestId;
      simulateIntent(next, pending);
    } else if (next === 'import-contact' && contactImports.openNext(true)) {
      simulateIntent(next);
    }
  }, [walletReady, intent, cardInterruptible, voice.phase, inbox.pending, contactImport, pendingCount, contactImports, simulateIntent]);

  useEffect(() => {
    if (!walletOpen) {
      return undefined;
    }
    const intervalMs = channelProvisioning
      ? CHANNEL_REFRESH_INTERVAL_MS
      : ENV.EXPO_PUBLIC_WALLET_STATUS_POLL_MS;
    const refreshTimer = setInterval(() => void refreshWallet(), intervalMs);
    return () => clearInterval(refreshTimer);
  }, [walletOpen, channelProvisioning, refreshWallet]);

  const panel = pickHomePanel({
    walletOpen,
    taskOpen: intent !== null,
    nodeOffline,
    errorMessage: session.errorMessage,
    connecting,
    channelProvisioning,
  });

  const connection = !walletOpen
    ? 'closed'
    : nodeOffline
      ? 'offline'
      : 'connected';
  const queuedContactsNote =
    pendingCount > 0
      ? pendingCount === 1
        ? '1 shared contact is waiting until the wallet connects.'
        : `${pendingCount} shared contacts are waiting until the wallet connects.`
      : null;

  return (
    <View style={styles.shell}>
      <StatusHeader connection={connection} onOpenProfile={() => simulateIntent('profile')} />
      <BalancesCard
        label={attention ? 'Last known balance' : 'Available balance'}
        usdm={formatUsdmBalance(session.wallet?.balanceUsdmBaseUnits ?? null)}
        sats={formatSats(session.wallet?.btcSpendableSat ?? null)}
      />

      {/* Above every panel: with a card open, Back still closes it while the
          offline, error, connecting or provisioning panel stands in for it. */}
      <BackActionProvider active={intent !== null} onFallback={() => simulateIntent(null)}>
      {intent !== null ? (
        <>
          {nodeOffline && (
            <View style={styles.offlineBanner}>
              <Text accessibilityLiveRegion="polite" style={styles.offlineNotice}>
                Wallet offline. This task stays open.
              </Text>
              <ActionButton
                label="Reconnect"
                variant="outlined"
                attention
                onPress={() => void session.openWallet()}
              />
            </View>
          )}
          <DynamicFrame
            intent={intent}
            onClearIntent={() => simulateIntent(null)}
            onSelectIntent={(next) => simulateIntent(next)}
            payload={payload}
            onInterruptibleChange={setSendWaiting}
          />
        </>
      ) : panel === 'offline' ? (
        <TaskPanel variant="attention">
          <View style={styles.statusPanel}>
            <View style={styles.statusCopy}>
              <Text style={styles.statusTitle}>{'Wallet unavailable'}</Text>
              <Text style={styles.statusBody}>No payment was submitted.</Text>
              <Text style={styles.statusBody}>Reconnect to continue.</Text>
              {queuedContactsNote !== null && (
                <Text style={styles.statusBody}>{queuedContactsNote}</Text>
              )}
            </View>
            <ActionButton
              label="Reconnect"
              variant="outlined"
              attention
              onPress={() => void session.openWallet()}
            />
          </View>
        </TaskPanel>
      ) : panel === 'error' ? (
        <TaskPanel variant="attention">
          <View style={styles.statusPanel}>
            <View style={styles.statusCopy}>
              <Text style={styles.statusTitle}>{'The wallet did not connect'}</Text>
              <Text style={styles.statusBody}>{session.errorMessage}</Text>
              {session.activeElsewhere ? (
                <Text style={styles.statusBody}>
                  If no other phone is using it, or that phone is lost, use the wallet here. Any
                  other phone will stop working with it.
                </Text>
              ) : null}
              {queuedContactsNote !== null && (
                <Text style={styles.statusBody}>{queuedContactsNote}</Text>
              )}
            </View>
            <ActionButton
              label="Try again"
              variant="primary"
              onPress={() => void session.openWallet()}
            />
            {session.activeElsewhere ? (
              <ActionButton
                label="Use the wallet on this phone"
                variant="outlined"
                attention
                onPress={() => void session.takeOverWallet()}
              />
            ) : null}
          </View>
        </TaskPanel>
      ) : panel === 'connecting' ? (
        <TaskPanel>
          <View style={styles.statusCopy}>
            <Text style={styles.panelTitle}>{'Connecting to your wallet node…'}</Text>
            <Text style={styles.statusBody}>
              Balances and payments appear as soon as it is ready.
            </Text>
          </View>
        </TaskPanel>
      ) : session.wallet?.provisionError != null && !session.wallet.channelReady ? (
        <TaskPanel variant="attention">
          <View style={styles.statusPanel}>
            <View style={styles.statusCopy}>
              <Text style={styles.statusTitle}>{`The ${ASSET.displayLabel} channel did not come up`}</Text>
              <Text style={styles.statusBody}>{session.wallet.provisionError}</Text>
            </View>
            <ActionButton
              label="Try again"
              variant="primary"
              onPress={() => void session.openWallet()}
            />
          </View>
        </TaskPanel>
      ) : panel === 'provisioning' ? (
        <TaskPanel>
          <View style={styles.statusCopy}>
            {session.wallet?.channelUnreachable === true ? (
              <>
                <Text style={styles.panelTitle}>Cannot reach the payment network</Text>
                <Text style={styles.statusBody}>
                  Your {ASSET.displayLabel} channel is still there. Sending and receiving come back
                  when the connection does.
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.panelTitle}>{`Opening your ${ASSET.displayLabel} channel…`}</Text>
                <Text style={styles.statusBody}>
                  Sending and receiving unlock when it is ready.
                </Text>
              </>
            )}
          </View>
        </TaskPanel>
      ) : (
        <DynamicFrame
          intent={intent}
          onClearIntent={() => simulateIntent(null)}
          onSelectIntent={(next) => simulateIntent(next)}
          payload={payload}
          onInterruptibleChange={setSendWaiting}
        />
      )}
      </BackActionProvider>

      <View style={styles.spacer} />

      <View style={styles.voiceRegion}>
        <RecordingControls
          recording={voice.recording}
          state={attention ? 'attention' : voice.busy ? 'processing' : 'idle'}
          onPressIn={voice.onPressIn}
          onPressOut={voice.onPressOut}
          lastClipUri={voice.lastClipUri}
        />
        {statusMessage !== null && (
          <View style={styles.voiceStatusRow}>
            {voice.busy && (
              <ActivityIndicator
                color={theme.voiceStates.idle.ink}
                accessibilityLabel="Working"
              />
            )}
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.voiceMessage, statusIsError && styles.voiceError]}
            >
              {statusMessage}
            </Text>
          </View>
        )}
      </View>

      <HistorySpendingLinks onOpen={(next) => simulateIntent(next)} />
    </View>
  );
}

const READ_ONLY_CARDS = new Set<IntentId>(['read-balance', 'read-transactions', 'read-spending-overview']);

/** Background poll cadence while the LSP provisions the USDm channel. */
const CHANNEL_REFRESH_INTERVAL_MS = 5_000;

const makeStyles = (theme: MetevoTheme) => ({
  shell: {
    flex: 1,
    width: '100%' as const,
    // Tablet: the reference frame stops at a phone-sized column, centred.
    maxWidth: designFrameWidth(),
    alignSelf: 'center' as const,
    paddingHorizontal: layout.screenPadding,
    paddingTop: scale(10),
    // Reference inset under the bottom controls (512 - 450.2 - 28.32).
    paddingBottom: scale(33.5),
    gap: layout.sectionGap,
  },
  spacer: {
    flex: 1,
    minHeight: scale(8),
  },
  statusPanel: {
    flex: 1,
    justifyContent: 'space-between' as const,
    gap: layout.rowGap,
  },
  statusCopy: {
    gap: layout.rowGap / 2,
  },
  panelTitle: {
    ...theme.typography.title,
    color: theme.voiceStates.idle.ink,
  },
  statusTitle: {
    ...theme.typography.title,
    color: theme.voiceStates.attention.ink,
  },
  statusBody: theme.typography.body,
  offlineBanner: {
    gap: layout.rowGap / 2,
  },
  offlineNotice: {
    ...theme.typography.caption,
    color: theme.voiceStates.attention.ink,
  },
  voiceRegion: {
    gap: layout.rowGap,
    alignItems: 'center' as const,
  },
  voiceStatusRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: layout.rowGap,
  },
  voiceMessage: {
    ...theme.typography.body,
    textAlign: 'center' as const,
  },
  voiceError: {
    color: theme.voiceStates.attention.ink,
  },
});
