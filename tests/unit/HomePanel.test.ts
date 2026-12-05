import {
  HomePanelState,
  pickHomePanel,
  safeWatchPayment,
  shouldShowOfflineBanner,
} from '../../src/utils/homePanel';

const idleOnline: HomePanelState = {
  walletOpen: true,
  taskOpen: false,
  nodeOffline: false,
  errorMessage: null,
  connecting: false,
  channelProvisioning: false,
};

describe('pickHomePanel', () => {
  it('shows the idle menu when the wallet is online and no card is open', () => {
    expect(pickHomePanel(idleOnline)).toBe('task');
    expect(shouldShowOfflineBanner(idleOnline)).toBe(false);
  });

  it('replaces the idle menu with the offline panel', () => {
    const state = { ...idleOnline, nodeOffline: true };
    expect(pickHomePanel(state)).toBe('offline');
    expect(shouldShowOfflineBanner(state)).toBe(false);
  });

  it('keeps an open card on screen while the node is offline and shows the offline banner', () => {
    const state = { ...idleOnline, taskOpen: true, nodeOffline: true };
    expect(pickHomePanel(state)).toBe('task');
    expect(shouldShowOfflineBanner(state)).toBe(true);
  });

  it('keeps an open card on screen when a refresh error arrives after the wallet opened', () => {
    expect(pickHomePanel({ ...idleOnline, taskOpen: true, errorMessage: 'timeout' })).toBe('task');
  });

  it('keeps an open card on screen while the wallet reconnects', () => {
    expect(pickHomePanel({ ...idleOnline, taskOpen: true, connecting: true })).toBe('task');
  });

  it('shows the connection panels before any wallet is open, even with a pending card', () => {
    const closed = { ...idleOnline, walletOpen: false, taskOpen: true };
    expect(pickHomePanel({ ...closed, connecting: true })).toBe('connecting');
    expect(pickHomePanel({ ...closed, errorMessage: 'no node' })).toBe('error');
  });

  it('shows channel provisioning instead of the idle menu', () => {
    expect(pickHomePanel({ ...idleOnline, channelProvisioning: true })).toBe('provisioning');
  });

  it('degrades a rejected payment watch to unknown instead of hanging in watching', async () => {
    await expect(
      safeWatchPayment(async () => {
        throw new Error('node disconnected');
      }),
    ).resolves.toEqual({ status: 'unknown' });
    await expect(safeWatchPayment(async () => ({ status: 'settled' }))).resolves.toEqual({
      status: 'settled',
    });
  });
});
