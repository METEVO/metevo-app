import {
  describeChannel,
  formatSats,
  formatUsdmBalance,
  usdmBaseUnitsToUsd,
} from '../../src/utils/balanceFormat';

describe('balance formatting', () => {
  it('shows USDm base units with two decimals', () => {
    expect(formatUsdmBalance(12_050_000_000)).toBe('120.50 USDm');
    expect(formatUsdmBalance(0)).toBe('0.00 USDm');
    expect(usdmBaseUnitsToUsd(12_050_000_000)).toBe(120.5);
    expect(usdmBaseUnitsToUsd(null)).toBeNull();
  });

  it('shows a dash when the USDm balance is unknown', () => {
    expect(formatUsdmBalance(null)).toBe('— USDm');
  });

  it('groups sats in thousands whatever the locale', () => {
    expect(formatSats(99_678_917)).toBe('99,678,917 sats');
    expect(formatSats(950)).toBe('950 sats');
  });

  it('shows a dash when the sats balance is unknown', () => {
    expect(formatSats(null)).toBe('— sats');
  });
});

describe('describeChannel', () => {
  it('reports Not connected with the disconnected caption before a wallet opens', () => {
    expect(describeChannel(null, 'online', false)).toEqual({
      label: 'Not connected',
      notes: ['The wallet is not connected yet.'],
    });
  });

  it('reports Opening… while the channel is still provisioning', () => {
    expect(describeChannel({ channelReady: false }, 'online', false)).toEqual({
      label: 'Opening…',
      notes: [],
    });
  });

  it('reports Ready with no notes on a live online channel', () => {
    expect(describeChannel({ channelReady: true }, 'online', false)).toEqual({
      label: 'Ready',
      notes: [],
    });
  });

  it('reports offline and demo captions when applicable', () => {
    expect(describeChannel({ channelReady: true }, 'offline', false)).toEqual({
      label: 'Ready',
      notes: ['The wallet is offline: these are the last known balances.'],
    });
    expect(describeChannel({ channelReady: true }, 'online', true)).toEqual({
      label: 'Ready',
      notes: ['Demo mode: no real money moves.'],
    });
    expect(describeChannel(null, 'offline', true)).toEqual({
      label: 'Not connected',
      notes: ['The wallet is not connected yet.', 'Demo mode: no real money moves.'],
    });
  });
});
