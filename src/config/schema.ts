import { z } from 'zod';

/**
 * Single source of truth for the app's own environment-dependent values.
 *
 * Rules:
 * - Every key here is app-facing and non-secret, declared with the
 *   EXPO_PUBLIC_ prefix (Expo embeds these into the bundle) and validated
 *   here. Never move a secret behind the EXPO_PUBLIC_ prefix.
 * - Connectivity secrets (LSP token, bitcoind RPC, RGB endpoints) are not
 *   app env at all: wdk mode loads them at runtime from the provisioned
 *   device config file (src/services/metevo/deviceConfig.ts).
 * - Node-side tooling (regtest script, future AI test scripts) keeps its
 *   own environment: scripts/test-metevo-flow.env.example.
 */

/** "true" / "false" -> boolean, with a default for unset keys. */
const boolFromEnv = (fallback: 'true' | 'false') =>
  z.preprocess(
    (value) => (value === undefined ? fallback : value),
    z.union([z.literal('true'), z.literal('false')]).transform((value) => value === 'true'),
  );

/** Integer from a string env value, bounded, with a default for unset or
 * empty keys (an empty value would otherwise coerce to 0). */
const intFromEnv = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce
      .number()
      .int()
      .min(min)
      .max(max)
      .default(fallback),
  );

/** Number (dB scale) from a string env value, bounded, with a default. */
const numberFromEnv = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === undefined ? undefined : value),
    z.coerce
      .number()
      .min(min)
      .max(max)
      .default(fallback),
  );

/** Non-empty trimmed string from env, with a default for unset keys. */
const stringFromEnv = (fallback: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).default(fallback),
  );

/**
 * Non-empty string or unset. An empty value counts as unset so the
 * committed template can list every key without forcing a value; a
 * whitespace-only or empty assigned value never reaches the app.
 */
const optionalNonEmptyString = () =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim().length === 0 ? undefined : value,
    z.string().min(1).optional(),
  );

/** Absolute http(s) URL or unset (empty counts as unset). */
const optionalUrl = () =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim().length === 0 ? undefined : value,
    z.string().url().optional(),
  );

const WSS_URL_PATTERN = /^wss:\/\/[a-z0-9.\-]+(:[0-9]{1,5})?(\/\S*)?$/i;
/** Cleartext ws:// is allowed only for a relay on this machine (adb reverse in development). */
const LOCAL_WS_URL_PATTERN = /^ws:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(\/\S*)?$/i;

/** Comma-separated wss:// URLs; entries are trimmed, empties dropped, and an
 * unset or empty value yields an empty list. */
const wssUrlListFromEnv = () =>
  z.preprocess(
    (value) =>
      value === undefined
        ? []
        : typeof value === 'string'
          ? value
              .split(',')
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0)
          : value,
    z.array(
      z
        .string()
        .refine(
          (url) => WSS_URL_PATTERN.test(url) || LOCAL_WS_URL_PATTERN.test(url),
          'must be a wss:// URL (ws:// only for localhost or 127.0.0.1)',
        ),
    ),
  );

/** Lightning peer URI: compressed pubkey (66 hex chars) @ host : port. */
const PEER_URI_PATTERN = /^[0-9a-f]{66}@[a-z0-9.\-]+:[0-9]{1,5}$/i;

const baseAppEnvSchema = z.object({
  // --- App flavour -----------------------------------------------------------
  EXPO_PUBLIC_METEVO_ENV: z.enum(['dev', 'prod']).default('dev'),
  EXPO_PUBLIC_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // --- Recording state machine (Step 3.4) --------------------------------------
  /** Silence window (ms) after which the recording stops itself (3s per sketch). */
  EXPO_PUBLIC_RECORDING_SILENCE_TIMEOUT_MS: intFromEnv(3000, 250, 10_000),
  /** Mic level (dB, -160..0) above which audio counts as speech, not silence. */
  EXPO_PUBLIC_RECORDING_SILENCE_THRESHOLD_DB: numberFromEnv(-40, -160, 0),
  /** How often (ms) the mic metering is polled (visualizer + silence timer). */
  EXPO_PUBLIC_RECORDING_METER_POLL_MS: intFromEnv(150, 50, 1000),
  /** Kill switch for the automatic stop (false = stop only on second tap). */
  EXPO_PUBLIC_RECORDING_ALLOW_AUTO_STOP: boolFromEnv('true'),

  // --- Wallet session (Step: onboarding + wallet setup) ------------------------
  /** Wallet runtime: "mock" simulates the full setup flow (Expo Go demos),
   * "wdk" drives the real @utexo/wdk-rgb-lightning node (debug APK builds),
   * and "remote" drives an rgb-lightning-node daemon over its REST API. */
  EXPO_PUBLIC_WALLET_MODE: z.enum(['mock', 'wdk', 'remote']).default('mock'),
  /** Bitcoin network for the embedded wallet node. Mainnet is refused: the
   * UTEXO Lightning APIs this alpha uses are not available there. */
  EXPO_PUBLIC_WALLET_NETWORK: z.enum(['regtest', 'testnet', 'signet']).default('regtest'),
  /** How long wdk mode waits for the LSP to provision the USDm channel before
   * continuing without one. */
  EXPO_PUBLIC_CHANNEL_PROVISION_TIMEOUT_MS: intFromEnv(120_000, 5_000, 600_000),
  /** How the real wallet node is hosted in wdk mode: "inprocess" drives the
   * WDK module from the app's JS runtime (Node tooling/scripts); "bare"
   * hosts it in a Bare worklet (the mobile device path). */
  EXPO_PUBLIC_WALLET_TRANSPORT: z.enum(['inprocess', 'bare']).default('inprocess'),
  /** Require biometrics before the wallet session opens. Off by default:
   * remote mode keeps no secret on the phone, the node does. */
  EXPO_PUBLIC_WALLET_AUTH: boolFromEnv('false'),
  /** How often (ms) the home shell refreshes balances and the connection state. */
  EXPO_PUBLIC_WALLET_STATUS_POLL_MS: intFromEnv(10_000, 2_000, 120_000),

  // --- Remote RLN node (EXPO_PUBLIC_WALLET_MODE=remote) ------------------------
  /** REST base URL of the node holding this wallet's keys. A USB phone uses
   * http://localhost:3001 and an `adb reverse` to its own node. */
  EXPO_PUBLIC_RLN_NODE_URL: optionalUrl(),
  EXPO_PUBLIC_RLN_REQUEST_TIMEOUT_MS: intFromEnv(15_000, 1_000, 120_000),
  /** Ticker of the USDm asset; ignored when the asset id is pinned below. */
  EXPO_PUBLIC_RLN_USDM_TICKER: stringFromEnv('USDM'),
  EXPO_PUBLIC_RLN_USDM_ASSET_ID: optionalNonEmptyString(),
  /** Peer (pubkey@host:port) connected when the wallet opens; unset skips it. */
  EXPO_PUBLIC_RLN_PEER_URI: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim().length === 0 ? undefined : value,
    z.string().regex(PEER_URI_PATTERN).optional(),
  ),

  // --- Payment asset (regtest USDm, Mutinynet USDT) ----------------------------
  /** Ticker of the payment asset; unset falls back to EXPO_PUBLIC_RLN_USDM_TICKER.
   * Labels come from src/config/asset.ts, never from this raw value. */
  EXPO_PUBLIC_ASSET_TICKER: optionalNonEmptyString(),
  /** Pinned RGB asset id (Mutinynet: from the maker's /api/v1/market/assets);
   * unset falls back to EXPO_PUBLIC_RLN_USDM_ASSET_ID. Never hardcoded. */
  EXPO_PUBLIC_ASSET_ID: optionalNonEmptyString(),
  /** Decimal places of the asset: 8 for regtest USDm, 6 for Mutinynet USDT. */
  EXPO_PUBLIC_ASSET_PRECISION: intFromEnv(8, 0, 8),

  // --- Swaps and invoice transport (Mutinynet) ---------------------------------
  /** KaleidoSwap maker base URL; unset leaves maker swaps off. */
  EXPO_PUBLIC_SWAP_MAKER_URL: optionalUrl(),
  /** Nostr relays (comma-separated wss:// URLs; ws:// only for localhost) for invoice request/return. */
  EXPO_PUBLIC_NOSTR_RELAYS: wssUrlListFromEnv(),
  /** How invoice requests travel between phones: "lsp" (the LSP relay, the
   * current flow) or "nostr" (needs at least one relay). */
  EXPO_PUBLIC_INVOICE_TRANSPORT: z.enum(['lsp', 'nostr']).default('lsp'),

  // --- Voice AI (on-device QVAC models, English) -------------------------------
  /** English Whisper STT model: a QVAC registry preset name (the SDK
   * downloads and checksum-verifies it on device on first use) or a local
   * model file name resolved under <documents>/models/whisper for offline
   * sideloading. The voice agent runs English only. */
  EXPO_PUBLIC_QVAC_WHISPER_MODEL_ENGLISH: stringFromEnv('WHISPER_SMALL_Q8_0'),
  /** Qwen LLM model: a QVAC registry preset name (downloaded on device on
   * first use) or a local model file name resolved under
   * <documents>/models/qwen for offline sideloading — the registry hub is
   * not reachable from every demo network. Unset means registry-first. */
  EXPO_PUBLIC_QVAC_LLM_MODEL_FILE: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  /** TTS model: a QVAC registry preset name or a local model file path. */
  EXPO_PUBLIC_QVAC_TTS_MODEL: stringFromEnv('TTS_MULTILINGUAL_SUPERTONIC3_Q8_0'),
  /** Speech synthesis engine behind the loaded TTS model. */
  EXPO_PUBLIC_QVAC_TTS_ENGINE: z
    .enum(['supertonic', 'parler', 'chatterbox', 'cosyvoice3', 'audio8'])
    .default('supertonic'),
  /** Baked voice id for engines that take one (Supertonic: F1, F2, M1, M2). */
  EXPO_PUBLIC_QVAC_TTS_VOICE: stringFromEnv('F1'),
  /** Language code spoken when the selected language is not synthesizable. */
  EXPO_PUBLIC_QVAC_TTS_FALLBACK_LANGUAGE: stringFromEnv('en'),
  /** Free the TTS model after each announcement (one small model at a time). */
  EXPO_PUBLIC_QVAC_TTS_UNLOAD_AFTER_USE: boolFromEnv('true'),

  /** Enables new real purchases only; saved submitted orders still recover. */
  EXPO_PUBLIC_REAL_USDM_PURCHASE: boolFromEnv('false'),

  // --- Network target (Step: payment flows) -----------------------------------
  /** Demo provisioning preset: "regtest" (local metevo-infra) or "signet"
   * (public signet LSP). Selects which device-config profile the setup
   * flow expects; endpoints/credentials themselves stay OUT of app env and
   * are provisioned per target via scripts/device-wallet-config.json. */
  EXPO_PUBLIC_NETWORK_TARGET: z.enum(['regtest', 'signet']).default('regtest'),

  // --- Transfer settlement watcher (Step: refreshTransfers loop) ---------------
  /** How often (ms) the watcher calls refreshTransfers/listTransfers. */
  EXPO_PUBLIC_TRANSFER_POLL_INTERVAL_MS: intFromEnv(2_000, 250, 60_000),
  /** How long (ms) a watch may stay Pending before the outcome is reported
   * as unknown (never guessed as settled). */
  EXPO_PUBLIC_TRANSFER_SETTLE_TIMEOUT_MS: intFromEnv(120_000, 10_000, 900_000),

  // --- Local P2P link (Step: NFC + Wi-Fi Direct) --------------------------------
  /** TCP port the receiver's Wi-Fi Direct group serves the invoice fetch
   * protocol on (the group runs on the 192.168.49.x subnet). */
  EXPO_PUBLIC_LOCAL_LINK_PORT: intFromEnv(48_444, 1024, 65_535),
  // --- Contacts ---------------------------------------------------------------
  // Demo stand-in for "Ask for METEVO contact": answers with a made-up,
  // payable contact. Off unless a demo build turns it on explicitly.
  EXPO_PUBLIC_DEMO_CONTACT_RELAY: boolFromEnv('false'),
});

/** Every public key the app reads; each needs a literal access in env.ts. */
export const APP_ENV_KEYS = Object.keys(baseAppEnvSchema.shape);

export const appEnvSchema = baseAppEnvSchema.superRefine((env, context) => {
  if (env.EXPO_PUBLIC_WALLET_MODE === 'remote' && env.EXPO_PUBLIC_RLN_NODE_URL === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPO_PUBLIC_RLN_NODE_URL'],
      message: 'required when EXPO_PUBLIC_WALLET_MODE=remote',
    });
  }
  // Release builds forbid cleartext traffic, and the node URL reaches a
  // key-holding wallet: anything outside dev must be TLS.
  if (
    env.EXPO_PUBLIC_METEVO_ENV === 'prod' &&
    env.EXPO_PUBLIC_RLN_NODE_URL !== undefined &&
    !env.EXPO_PUBLIC_RLN_NODE_URL.startsWith('https://')
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPO_PUBLIC_RLN_NODE_URL'],
      message: 'must use https:// in prod',
    });
  }
  if (
    env.EXPO_PUBLIC_ASSET_ID !== undefined &&
    env.EXPO_PUBLIC_RLN_USDM_ASSET_ID !== undefined &&
    env.EXPO_PUBLIC_ASSET_ID !== env.EXPO_PUBLIC_RLN_USDM_ASSET_ID
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPO_PUBLIC_ASSET_ID'],
      message: 'must equal EXPO_PUBLIC_RLN_USDM_ASSET_ID when both are set',
    });
  }
  // Off regtest a ticker lookup is ambiguous: anyone can issue the same ticker.
  // The asset id is the only identity, so require it before a payment can start.
  if (
    env.EXPO_PUBLIC_WALLET_NETWORK !== 'regtest' &&
    env.EXPO_PUBLIC_ASSET_ID === undefined &&
    env.EXPO_PUBLIC_RLN_USDM_ASSET_ID === undefined
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPO_PUBLIC_ASSET_ID'],
      message: 'must pin the asset id outside regtest',
    });
  }
  if (env.EXPO_PUBLIC_INVOICE_TRANSPORT === 'nostr' && env.EXPO_PUBLIC_NOSTR_RELAYS.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPO_PUBLIC_NOSTR_RELAYS'],
      message: 'at least one relay is required when EXPO_PUBLIC_INVOICE_TRANSPORT=nostr',
    });
  }
});

export type AppEnv = z.infer<typeof appEnvSchema>;
export type EnvInput = Record<string, unknown>;
