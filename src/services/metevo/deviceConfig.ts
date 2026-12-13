import * as FileSystem from 'expo-file-system/legacy';
import { z } from 'zod';

import { ENV } from '../../config/env';
import { regtestDevHooksEnabled } from '../../config/regtestDev';

/**
 * Device-provisioned wallet configuration for wdk mode.
 *
 * There is one LSP in the METEVO architecture: the running utexo-lsp
 * instance serves both the HTTP API (the /metevo/* buy and claim routes)
 * and the Lightning peer interface (channel provisioning). The config
 * below describes that single service's two connection facets.
 *
 * Connectivity secrets (LSP bearer token, bitcoind RPC credentials) must
 * never ride the EXPO_PUBLIC_ prefix: Expo inlines those into the shipped
 * bundle, where they are recoverable by anyone holding the APK. Instead,
 * a debug build reads them at runtime from a JSON file pushed into the
 * app's internal storage (see scripts/push-device-config.cjs).
 */

export class WalletConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WalletConfigError';
  }
}

const DEVICE_CONFIG_FILE = 'metevo-wallet-config.json';

/** Lightning peer URI: compressed pubkey (66 hex chars) @ host : port. */
const LSP_PEER_URI_PATTERN = /^[0-9a-f]{66}@[a-z0-9.\-]+:[0-9]{1,5}$/i;

const deviceConfigSchema = z
  .object({
    /** HTTP base URL of the LSP (the /metevo/* buy and claim routes). */
    lspApiUrl: z.string().url(),
    /** Bearer token for the LSP /metevo/* routes and the node peer link. */
    lspBearerToken: z.string().min(1),
    /** Lightning peer URI of the LSP (pubkey@host:port, from GET /get_info).
     * When present, the gateway connects the peer explicitly before waiting
     * for the LSP's channel-provisioning cron. */
    lspPeerUri: z.string().regex(LSP_PEER_URI_PATTERN).optional(),
    bitcoindRpcHost: z.string().min(1),
    bitcoindRpcPort: z.number().int().min(1).max(65_535),
    bitcoindRpcUsername: z.string().min(1),
    bitcoindRpcPassword: z.string().min(1),
    /** Esplora/Electrs indexer: host:port as in the utexo harness (e.g.
     * "127.0.0.1:50001"), or a full URL such as tcp://host:50001 or
     * https://esplora.signet.kaleidoswap.com (Mutinynet). */
    rgbIndexerUrl: z.string().min(1),
    /** RGB transport endpoint: rpc:// for a local proxy, rpcs:// behind TLS. */
    rgbProxyEndpoint: z
      .string()
      .url()
      .refine((value) => /^rpcs?:\/\//.test(value), 'must be rpc:// or rpcs://'),
    /** Absolute path of the APK's native library directory (legacy debug
     * provisioning field; kept optional for backward compatibility). */
    nativeLibraryDir: z.string().min(1).optional(),
    /** Optional encrypted VSS backup endpoint (e.g. https://vss.example.com/vss
     * or loopback http://127.0.0.1:8082/vss during regtest). */
    vssUrl: z.string().url().optional(),
    /** Allow http:// VSS URLs (regtest / loopback only). */
    vssAllowHttp: z.boolean().optional(),
    /** Allow starting with empty local state if VSS restore fails (false by default). */
    vssAllowEmptyRestore: z.boolean().optional(),
    /** Enable trusted no-broadcast virtual channels with the LSP (true by default). */
    enableVirtualChannelsV0: z.boolean().optional(),
    /** Dev regtest builds only: explicit mnemonic override for multi-device VSS
     * restore tests. Rejected in release builds and outside regtest. */
    regtestMnemonic: z.string().min(1).optional(),
    /** Dev regtest builds only: one-shot flag to take over a stale VSS fence on
     * a clean device during automated migration tests. Rejected in release
     * builds and outside regtest. */
    regtestClearFenceOnce: z.boolean().optional(),
  })
  .strict();

export type DeviceWalletConfig = z.infer<typeof deviceConfigSchema>;

/**
 * Remote mode runs no node on the phone: it reads only the RGB proxy (and,
 * for the LSP invoice relay, lspApiUrl + lspBearerToken). A Mutinynet
 * profile without our LSP therefore omits the LSP and bitcoind fields.
 */
const remoteDeviceConfigSchema = deviceConfigSchema
  .partial({
    lspApiUrl: true,
    lspBearerToken: true,
    bitcoindRpcHost: true,
    bitcoindRpcPort: true,
    bitcoindRpcUsername: true,
    bitcoindRpcPassword: true,
  })
  .refine(
    (config) => (config.lspApiUrl === undefined) === (config.lspBearerToken === undefined),
    { message: 'lspApiUrl and lspBearerToken must be provisioned together', path: ['lspBearerToken'] },
  );

export type RemoteDeviceWalletConfig = z.infer<typeof remoteDeviceConfigSchema>;

/**
 * Loads and validates the provisioned configuration for wdk mode (and the
 * LSP relay). Error messages describe field paths and reasons only - never
 * the values.
 */
export async function loadDeviceWalletConfig(): Promise<DeviceWalletConfig> {
  return loadProvisionedConfig(deviceConfigSchema);
}

/** Same file, validated for remote mode: LSP and bitcoind fields optional. */
export async function loadRemoteDeviceWalletConfig(): Promise<RemoteDeviceWalletConfig> {
  return loadProvisionedConfig(remoteDeviceConfigSchema);
}

async function loadProvisionedConfig<Config extends RemoteDeviceWalletConfig>(
  schema: z.ZodType<Config, z.ZodTypeDef, unknown>,
): Promise<Config> {
  const path = `${FileSystem.documentDirectory ?? ''}${DEVICE_CONFIG_FILE}`;

  let raw: string;
  try {
    raw = await FileSystem.readAsStringAsync(path);
  } catch {
    throw new WalletConfigError(
      'no device wallet configuration was provisioned; push metevo-wallet-config.json with scripts/push-device-config.cjs and reopen the wallet',
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new WalletConfigError(
      'the provisioned device wallet configuration is not valid JSON',
    );
  }

  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new WalletConfigError(
      `the provisioned device wallet configuration is invalid:\n${details}`,
    );
  }
  assertNoDevOverridesOutsideRegtestDev(parsed.data);
  assertTlsOutsideDev(parsed.data);
  return parsed.data;
}

/** The LSP bearer token must not travel in cleartext outside dev. */
function assertTlsOutsideDev(config: RemoteDeviceWalletConfig): void {
  if (ENV.EXPO_PUBLIC_METEVO_ENV !== 'prod') {
    return;
  }
  if (config.lspApiUrl !== undefined && !config.lspApiUrl.startsWith('https://')) {
    throw new WalletConfigError('lspApiUrl must use https:// when EXPO_PUBLIC_METEVO_ENV=prod');
  }
  if (!config.rgbProxyEndpoint.startsWith('rpcs://')) {
    throw new WalletConfigError('rgbProxyEndpoint must use rpcs:// when EXPO_PUBLIC_METEVO_ENV=prod');
  }
}

function assertNoDevOverridesOutsideRegtestDev(config: RemoteDeviceWalletConfig): void {
  if (regtestDevHooksEnabled()) {
    return;
  }
  const hookFields = (['regtestMnemonic', 'regtestClearFenceOnce'] as const).filter(
    (field) => config[field] !== undefined,
  );
  if (hookFields.length > 0) {
    throw new WalletConfigError(
      `the device wallet configuration uses regtest dev-only fields (${hookFields.join(', ')}) which are disabled in this build`,
    );
  }
}

/** The full wallet-node configuration, ready to pass across the IPC bridge
 * or straight into the WDK manager (network comes from the app env). */
export function walletConfigFromDevice(
  device: DeviceWalletConfig,
): import('./wallet').MetevoWalletConfig {
  return {
    network: ENV.EXPO_PUBLIC_WALLET_NETWORK,
    dataDir: deviceDataDirectory(),
    lspBaseUrl: device.lspApiUrl,
    lspBearerToken: device.lspBearerToken,
    bitcoindRpcHost: device.bitcoindRpcHost,
    bitcoindRpcPort: device.bitcoindRpcPort,
    bitcoindRpcUsername: device.bitcoindRpcUsername,
    bitcoindRpcPassword: device.bitcoindRpcPassword,
    indexerUrl: device.rgbIndexerUrl,
    proxyEndpoint: device.rgbProxyEndpoint,
    ...(device.vssUrl ? { vssUrl: device.vssUrl } : {}),
    ...(device.vssAllowHttp !== undefined ? { vssAllowHttp: device.vssAllowHttp } : {}),
    ...(device.vssAllowEmptyRestore !== undefined
      ? { vssAllowEmptyRestore: device.vssAllowEmptyRestore }
      : {}),
    ...(device.enableVirtualChannelsV0 !== undefined
      ? { enableVirtualChannelsV0: device.enableVirtualChannelsV0 }
      : {}),
  };
}

function deviceDataDirectory(): string {
  const base = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
  return `${base.replace(/^file:\/\//, '')}wdk-wallet`;
}
