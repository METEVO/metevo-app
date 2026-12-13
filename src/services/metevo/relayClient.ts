import { ENV } from '../../config/env';
import {
  loadDeviceWalletConfig,
  loadRemoteDeviceWalletConfig,
  WalletConfigError,
} from './deviceConfig';
import { MetevoLspClient } from './lsp-api';

/**
 * One place that turns the provisioned device config into an LSP client.
 * Both halves of the relay use it: the payer's request/poll flow and the
 * recipient's inbox poll.
 */
export async function loadRelayClient(): Promise<MetevoLspClient> {
  // The token is a credential: it only ever comes from the provisioned
  // device config, never from EXPO_PUBLIC_* (those values ship in the APK).
  const device =
    ENV.EXPO_PUBLIC_WALLET_MODE === 'remote'
      ? await loadRemoteDeviceWalletConfig()
      : await loadDeviceWalletConfig();
  if (device.lspApiUrl === undefined || device.lspBearerToken === undefined) {
    throw new WalletConfigError(
      'the invoice relay needs lspApiUrl and lspBearerToken in the device wallet configuration',
    );
  }
  return new MetevoLspClient({
    baseUrl: device.lspApiUrl,
    bearerToken: device.lspBearerToken,
  });
}

/** The relay has no server in mock mode; the in-process relay stands in. */
export function relayAvailable(): boolean {
  return ENV.EXPO_PUBLIC_WALLET_MODE !== 'mock';
}
