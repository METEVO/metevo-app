import { ENV } from './env';

/**
 * True only in dev builds (`__DEV__ === true`) targeting regtest.
 * Release builds (`__DEV__ === false`) and non-regtest networks always return
 * false so regtest auth bypasses and config overrides cannot reach release APKs.
 */
export function regtestDevHooksEnabled(): boolean {
  return (
    typeof __DEV__ === 'boolean' &&
    __DEV__ &&
    ENV.EXPO_PUBLIC_WALLET_NETWORK === 'regtest'
  );
}
