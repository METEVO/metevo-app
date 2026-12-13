import { AppEnv, appEnvSchema, EnvInput } from './schema';

/**
 * Raw values exactly as found in the environment.
 *
 * Expo inlines an `EXPO_PUBLIC_*` value only where the code reads it with a
 * literal property access (`process.env.EXPO_PUBLIC_X`); in a release bundle
 * the spread alone carries none of them and every schema default would win.
 * Every key of the schema is therefore listed here; AppEnvLiteralAccess.test
 * fails when a new key is added to the schema without its line.
 */
const RAW_ENV: EnvInput = {
  ...process.env,
  // Expo inlines a public key into a release bundle only through a literal
  // property access.
  EXPO_PUBLIC_DEMO_CONTACT_RELAY: process.env.EXPO_PUBLIC_DEMO_CONTACT_RELAY,
  EXPO_PUBLIC_METEVO_ENV: process.env.EXPO_PUBLIC_METEVO_ENV,
  EXPO_PUBLIC_LOG_LEVEL: process.env.EXPO_PUBLIC_LOG_LEVEL,
  EXPO_PUBLIC_RECORDING_SILENCE_TIMEOUT_MS: process.env.EXPO_PUBLIC_RECORDING_SILENCE_TIMEOUT_MS,
  EXPO_PUBLIC_RECORDING_SILENCE_THRESHOLD_DB: process.env.EXPO_PUBLIC_RECORDING_SILENCE_THRESHOLD_DB,
  EXPO_PUBLIC_RECORDING_METER_POLL_MS: process.env.EXPO_PUBLIC_RECORDING_METER_POLL_MS,
  EXPO_PUBLIC_RECORDING_ALLOW_AUTO_STOP: process.env.EXPO_PUBLIC_RECORDING_ALLOW_AUTO_STOP,
  EXPO_PUBLIC_REAL_USDM_PURCHASE: process.env.EXPO_PUBLIC_REAL_USDM_PURCHASE,
  EXPO_PUBLIC_WALLET_MODE: process.env.EXPO_PUBLIC_WALLET_MODE,
  EXPO_PUBLIC_WALLET_NETWORK: process.env.EXPO_PUBLIC_WALLET_NETWORK,
  EXPO_PUBLIC_CHANNEL_PROVISION_TIMEOUT_MS: process.env.EXPO_PUBLIC_CHANNEL_PROVISION_TIMEOUT_MS,
  EXPO_PUBLIC_WALLET_TRANSPORT: process.env.EXPO_PUBLIC_WALLET_TRANSPORT,
  EXPO_PUBLIC_WALLET_AUTH: process.env.EXPO_PUBLIC_WALLET_AUTH,
  EXPO_PUBLIC_WALLET_STATUS_POLL_MS: process.env.EXPO_PUBLIC_WALLET_STATUS_POLL_MS,
  EXPO_PUBLIC_RLN_NODE_URL: process.env.EXPO_PUBLIC_RLN_NODE_URL,
  EXPO_PUBLIC_RLN_REQUEST_TIMEOUT_MS: process.env.EXPO_PUBLIC_RLN_REQUEST_TIMEOUT_MS,
  EXPO_PUBLIC_RLN_USDM_TICKER: process.env.EXPO_PUBLIC_RLN_USDM_TICKER,
  EXPO_PUBLIC_RLN_USDM_ASSET_ID: process.env.EXPO_PUBLIC_RLN_USDM_ASSET_ID,
  EXPO_PUBLIC_RLN_PEER_URI: process.env.EXPO_PUBLIC_RLN_PEER_URI,
  EXPO_PUBLIC_ASSET_TICKER: process.env.EXPO_PUBLIC_ASSET_TICKER,
  EXPO_PUBLIC_ASSET_ID: process.env.EXPO_PUBLIC_ASSET_ID,
  EXPO_PUBLIC_ASSET_PRECISION: process.env.EXPO_PUBLIC_ASSET_PRECISION,
  EXPO_PUBLIC_SWAP_MAKER_URL: process.env.EXPO_PUBLIC_SWAP_MAKER_URL,
  EXPO_PUBLIC_NOSTR_RELAYS: process.env.EXPO_PUBLIC_NOSTR_RELAYS,
  EXPO_PUBLIC_INVOICE_TRANSPORT: process.env.EXPO_PUBLIC_INVOICE_TRANSPORT,
  EXPO_PUBLIC_QVAC_WHISPER_MODEL_ENGLISH: process.env.EXPO_PUBLIC_QVAC_WHISPER_MODEL_ENGLISH,
  EXPO_PUBLIC_QVAC_LLM_MODEL_FILE: process.env.EXPO_PUBLIC_QVAC_LLM_MODEL_FILE,
  EXPO_PUBLIC_QVAC_TTS_MODEL: process.env.EXPO_PUBLIC_QVAC_TTS_MODEL,
  EXPO_PUBLIC_QVAC_TTS_ENGINE: process.env.EXPO_PUBLIC_QVAC_TTS_ENGINE,
  EXPO_PUBLIC_QVAC_TTS_VOICE: process.env.EXPO_PUBLIC_QVAC_TTS_VOICE,
  EXPO_PUBLIC_QVAC_TTS_FALLBACK_LANGUAGE: process.env.EXPO_PUBLIC_QVAC_TTS_FALLBACK_LANGUAGE,
  EXPO_PUBLIC_QVAC_TTS_UNLOAD_AFTER_USE: process.env.EXPO_PUBLIC_QVAC_TTS_UNLOAD_AFTER_USE,
  EXPO_PUBLIC_NETWORK_TARGET: process.env.EXPO_PUBLIC_NETWORK_TARGET,
  EXPO_PUBLIC_TRANSFER_POLL_INTERVAL_MS: process.env.EXPO_PUBLIC_TRANSFER_POLL_INTERVAL_MS,
  EXPO_PUBLIC_TRANSFER_SETTLE_TIMEOUT_MS: process.env.EXPO_PUBLIC_TRANSFER_SETTLE_TIMEOUT_MS,
  EXPO_PUBLIC_LOCAL_LINK_PORT: process.env.EXPO_PUBLIC_LOCAL_LINK_PORT,
};

let cached: AppEnv | null = null;

/**
 * Parse + validate the environment exactly once, eagerly at import time.
 * Deliberate fail-fast: a broken `.env` must crash at startup with a clear
 * message instead of misbehaving silently mid-flow.
 */
export function loadEnv(): AppEnv {
  if (cached !== null) {
    return cached;
  }

  const parsed = appEnvSchema.safeParse(RAW_ENV);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(
      ['METEVO environment validation failed.', 'Fix the values in .env / .env.local:', details].join('\n'),
    );
  }

  cached = parsed.data;
  return cached;
}

/**
 * The validated, immutable app environment.
 * Import this everywhere instead of touching `process.env` directly.
 */
export const ENV: AppEnv = loadEnv();
