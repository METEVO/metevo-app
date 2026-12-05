import React, { useCallback, useEffect, useRef } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { BalancesCard } from '../components/BalancesCard';
import { AttentionSignalProvider, useAttentionActive } from '../components/AttentionSignal';
import { DynamicFrame } from '../components/DynamicFrame';
import { HistorySpendingLinks } from '../components/HistorySpendingLinks';
import { RecordingControls } from '../components/RecordingControls';
import { StatusHeader } from '../components/StatusHeader';
import { TaskPanel } from '../components/TaskPanel';
import { ActionButton } from '../components/ui/ActionButton';
import { layout, scale } from '../components/styles';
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
import { wasmCall } from '../services/metevo/wasmBridge';
import { archiveRecording } from '../utils/recordingArchive';
import { pendingHomeEvent } from '../utils/pendingHomeEvent';

/**
 * Main (only) screen. The app opens straight into the connected home shell:
 * the wallet (the Docker regtest node in remote mode) connects by itself on
 * mount and the hold-to-talk voice agent is ready from the first frame.
 * There is no sign-in and no wallet creation.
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
  const { refreshWallet } = session;

  // One arbiter for incoming invoice requests and shared contacts. Neither
  // an external link nor an inbox poll may replace an active task.
  const walletReady = !connecting && !nodeOffline && !channelProvisioning && session.errorMessage === null;
  useEffect(() => {
    const pending = inbox.pending;
    const next = pendingHomeEvent({
      walletReady,
      cardBusy: intent !== null,
      invoiceCardOpen: intent === 'invoice-request',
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
  }, [walletReady, intent, voice.phase, inbox.pending, contactImport, pendingCount, contactImports, simulateIntent]);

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
      <Pressable
        onLongPress={() => {
          // Diagnostics only: outbound channel-open probe (header long-press).
          if (ENV.EXPO_PUBLIC_WALLET_MODE === 'wasm' && process.env.EXPO_PUBLIC_WASM_DIAG === '1') {
            void wasmCall('openTest').catch(() => {});
          }
        }}
      >
        <StatusHeader connection={connection} onOpenProfile={() => simulateIntent('profile')} />
      </Pressable>
      <Pressable
        onLongPress={() => {
          // Diagnostics only: one-shot wallet dump on the balance card.
          if (ENV.EXPO_PUBLIC_WALLET_MODE === 'wasm' && process.env.EXPO_PUBLIC_WASM_DIAG === '1') {
            void wasmCall('diagFull').catch(() => {});
          }
        }}
      >
        <BalancesCard
          label={attention ? 'Last known balance' : 'Available balance'}
          usdm={formatUsdmBalance(session.wallet?.balanceUsdmBaseUnits ?? null)}
          sats={formatSats(session.wallet?.btcSpendableSat ?? null)}
        />
      </Pressable>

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
              <Text style={styles.statusTitle}>{'The USDm channel did not come up'}</Text>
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
            <Text style={styles.panelTitle}>{'Opening your USDm channel…'}</Text>
            <Text style={styles.statusBody}>
              Sending and receiving unlock when it is ready.
            </Text>
          </View>
        </TaskPanel>
      ) : (
        <DynamicFrame
          intent={intent}
          onClearIntent={() => simulateIntent(null)}
          onSelectIntent={(next) => simulateIntent(next)}
          payload={payload}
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
