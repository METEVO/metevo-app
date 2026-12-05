/** What the Home's central panel shows. */
export type HomePanel = 'offline' | 'error' | 'connecting' | 'provisioning' | 'task';

export interface HomePanelState {
  walletOpen: boolean;
  /** A card is open (a payment, a request, contacts…). */
  taskOpen: boolean;
  nodeOffline: boolean;
  errorMessage: string | null;
  connecting: boolean;
  channelProvisioning: boolean;
}

/**
 * An open card stays on screen while the node is unreachable or reports a
 * refresh error: unmounting it would hide a payment already sent, and
 * reopening it would ask the recipient for a second invoice. The status
 * panels only replace the idle menu (or render before any wallet is open).
 */
export function pickHomePanel(state: HomePanelState): HomePanel {
  if (state.walletOpen && state.taskOpen) return 'task';
  if (state.nodeOffline) return 'offline';
  if (state.errorMessage !== null) return 'error';
  if (state.connecting) return 'connecting';
  if (state.channelProvisioning) return 'provisioning';
  return 'task';
}

/** Whether the compact offline + Reconnect banner renders above an open card. */
export function shouldShowOfflineBanner(state: HomePanelState): boolean {
  return pickHomePanel(state) === 'task' && state.nodeOffline;
}

/** Runs a payment watch promise and degrades a node disconnect/rejection to
 * 'unknown' instead of leaving the card stuck on 'watching'. */
export async function safeWatchPayment<T extends { status: string }>(
  watch: () => Promise<T>,
): Promise<T | { status: 'unknown' }> {
  try {
    return await watch();
  } catch {
    return { status: 'unknown' };
  }
}
