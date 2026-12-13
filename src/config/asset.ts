import { ENV } from './env';
import type { AppEnv } from './schema';

/**
 * The stablecoin this build moves over RGB Lightning: USDm on the local
 * regtest stack, the KaleidoSwap test USDT on Mutinynet. Every amount
 * conversion and every user-facing name of the asset goes through here.
 */
export interface AssetConfig {
  ticker: string;
  /** Pinned RGB asset id; null leaves the lookup to the node by ticker. */
  assetId: string | null;
  /** Decimal places of one whole unit in RGB base units. */
  precision: number;
  /** Name written on screen and in the history. */
  displayLabel: string;
  /** Name read out by the voice. */
  spokenName: string;
  baseUnitsPerWhole: number;
}

export type AssetEnv = Pick<
  AppEnv,
  | 'EXPO_PUBLIC_ASSET_TICKER'
  | 'EXPO_PUBLIC_RLN_USDM_TICKER'
  | 'EXPO_PUBLIC_ASSET_ID'
  | 'EXPO_PUBLIC_RLN_USDM_ASSET_ID'
  | 'EXPO_PUBLIC_ASSET_PRECISION'
  | 'EXPO_PUBLIC_WALLET_NETWORK'
>;

const MAX_PRECISION = 8;
const TEST_NETWORKS: ReadonlySet<string> = new Set(['regtest', 'testnet', 'signet', 'signetcustom']);

function assetNames(
  ticker: string,
  network: string,
): Pick<AssetConfig, 'displayLabel' | 'spokenName'> {
  const upperTicker = ticker.toUpperCase();
  if (upperTicker === 'USDM') {
    return { displayLabel: 'USDm', spokenName: 'USDm' };
  }
  // A test-network USDT is not Tether USD₮: the label must say so.
  if (upperTicker === 'USDT' && TEST_NETWORKS.has(network)) {
    return { displayLabel: 'USDT (test)', spokenName: 'USDT' };
  }
  return { displayLabel: ticker, spokenName: ticker };
}

export function resolveAssetConfig(env: AssetEnv): AssetConfig {
  const ticker = (env.EXPO_PUBLIC_ASSET_TICKER ?? env.EXPO_PUBLIC_RLN_USDM_TICKER).trim();
  const precision = env.EXPO_PUBLIC_ASSET_PRECISION;
  if (!Number.isInteger(precision) || precision < 0 || precision > MAX_PRECISION) {
    throw new Error(`asset precision must be an integer from 0 to ${MAX_PRECISION}`);
  }
  // A known ticker has exactly one precision. Guessing it is a 100x error:
  // a USDT amount scaled with 8 instead of 6 moves 100x more base units.
  const upperTicker = ticker.toUpperCase();
  if (upperTicker === 'USDT' && precision !== 6) {
    throw new Error('USDT precision must be 6');
  }
  if (upperTicker === 'USDM' && precision !== 8) {
    throw new Error('USDm precision must be 8');
  }
  return {
    ticker,
    assetId: env.EXPO_PUBLIC_ASSET_ID ?? env.EXPO_PUBLIC_RLN_USDM_ASSET_ID ?? null,
    precision,
    ...assetNames(ticker, env.EXPO_PUBLIC_WALLET_NETWORK),
    baseUnitsPerWhole: 10 ** precision,
  };
}

export const ASSET: AssetConfig = resolveAssetConfig(ENV);

/** Whole units (20, 20.5) to the integer base units an RGB invoice carries. */
export function wholeToBaseUnits(amount: number, asset: AssetConfig = ASSET): number {
  return Math.round(amount * asset.baseUnitsPerWhole);
}

export function baseUnitsToWhole(baseUnits: number, asset: AssetConfig = ASSET): number {
  return baseUnits / asset.baseUnitsPerWhole;
}

/** "20.00 USDm" / "20.00 USDT (test)". */
export function formatAssetAmount(amount: number, asset: AssetConfig = ASSET): string {
  return `${amount.toFixed(2)} ${asset.displayLabel}`;
}
