import { ASSET, AssetConfig, baseUnitsToWhole, formatAssetAmount } from '../config/asset';

/** Decimal places of the configured asset (8 for USDm, 6 for test USDT). */
export const USDM_PRECISION_DIGITS = ASSET.precision;

const DEMO_NOTE = 'Demo mode: no real money moves.';
const OFFLINE_NOTE = 'The wallet is offline: these are the last known balances.';
const NOT_CONNECTED_NOTE = 'The wallet is not connected yet.';

export function usdmBaseUnitsToUsd(
  baseUnits: number | null,
  asset: AssetConfig = ASSET,
): number | null {
  if (baseUnits === null) {
    return null;
  }
  return baseUnitsToWhole(baseUnits, asset);
}

/** Formats the wallet's base units as the design's "20.00 USDm". */
export function formatUsdmBalance(baseUnits: number | null, asset: AssetConfig = ASSET): string {
  const usd = usdmBaseUnitsToUsd(baseUnits, asset);
  if (usd === null) {
    return `— ${asset.displayLabel}`;
  }
  return formatAssetAmount(usd, asset);
}

/**
 * Strict parse of a typed amount into base units. Accepts "20", "20.5",
 * "20,5" (decimal-pad comma) and at most the asset's precision in decimals;
 * anything else (thousand separators, exponent notation, trailing text) is
 * rejected instead of being truncated to a different amount.
 */
export function parseAmountBaseUnits(raw: string, asset: AssetConfig = ASSET): number | null {
  const fractionPattern = asset.precision > 0 ? `(?:[.,](\\d{1,${asset.precision}}))?` : '';
  const match = new RegExp(`^(\\d{1,9})${fractionPattern}$`).exec(raw.trim());
  if (match === null) {
    return null;
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(asset.precision, '0') || '0');
  const baseUnits = whole * asset.baseUnitsPerWhole + fraction;
  return Number.isSafeInteger(baseUnits) && baseUnits > 0 ? baseUnits : null;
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
