export const USDM_PRECISION_DIGITS = 8;

const DEMO_NOTE = 'Demo mode: no real money moves.';
const OFFLINE_NOTE = 'The wallet is offline: these are the last known balances.';
const NOT_CONNECTED_NOTE = 'The wallet is not connected yet.';

export function usdmBaseUnitsToUsd(baseUnits: number | null): number | null {
  if (baseUnits === null) {
    return null;
  }
  return baseUnits / 10 ** USDM_PRECISION_DIGITS;
}

/** Formats the wallet's USDm base units as the design's "20.00 USDm". */
export function formatUsdmBalance(baseUnits: number | null): string {
  const usd = usdmBaseUnitsToUsd(baseUnits);
  if (usd === null) {
    return '— USDm';
  }
  return `${usd.toFixed(2)} USDm`;
}

export function formatSats(sats: number | null): string {
  if (sats === null) {
    return '— sats';
  }
  // Fixed grouping: the reference design shows 99,678,917 regardless of locale.
  return `${sats.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} sats`;
}

export interface ChannelDescription {
  label: 'Not connected' | 'Ready' | 'Opening…';
  notes: string[];
}

/** Pure channel state and explanatory captions shown in ReadBalanceCard. */
export function describeChannel(
  wallet: { channelReady: boolean } | null,
  connection: 'online' | 'offline',
  demo: boolean,
): ChannelDescription {
  const label =
    wallet === null ? 'Not connected' : wallet.channelReady ? 'Ready' : 'Opening…';
  const notes: string[] = [];
  if (wallet === null) {
    notes.push(NOT_CONNECTED_NOTE);
  } else if (connection === 'offline') {
    notes.push(OFFLINE_NOTE);
  }
  if (demo) {
    notes.push(DEMO_NOTE);
  }
  return { label, notes };
}
