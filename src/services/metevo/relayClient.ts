import { ENV } from '../../config/env';
import { loadDeviceWalletConfig } from './deviceConfig';
import { MetevoLspClient } from './lsp-api';

/**
 * One place that turns the provisioned device config into an LSP client.
 * Both halves of the relay use it: the payer's request/poll flow and the
 * recipient's inbox poll.
 */
export async function loadRelayClient(): Promise<MetevoLspClient> {
  // Release APKs cannot read the run-as-provisioned config file. Allow a
  // build-time relay URL/token so the invoice relay still works there.
  const envBase = process.env.EXPO_PUBLIC_LSP_API_URL;
  const envToken = process.env.EXPO_PUBLIC_LSP_BEARER_TOKEN;
  if (envBase && envToken) {
    return new MetevoLspClient({ baseUrl: envBase, bearerToken: envToken });
  }
  const device = await loadDeviceWalletConfig();
  return new MetevoLspClient({
    baseUrl: device.lspApiUrl,
    bearerToken: device.lspBearerToken,
  });
}

/** The relay has no server in mock mode; the in-process relay stands in. */
export function relayAvailable(): boolean {
  return ENV.EXPO_PUBLIC_WALLET_MODE !== 'mock';
}
