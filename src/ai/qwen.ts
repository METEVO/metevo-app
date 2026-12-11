import { completion, loadModel, unloadModel, QWEN3_600M_INST_Q4 } from '@qvac/sdk';

import { ENV } from '../config/env';
import { localModelPath } from './localModel';
import { ModelDownloadProgress } from './whisper';

/**
 * QVAC Qwen intent parser: turns the transcript into the strict wallet
 * JSON the home agent maps onto intent cards. The schema and rules come
 * from the METEVO reference parser; `/no_think` keeps the small model
 * answer-only.
 */

const walletSchema = {
  type: 'object',
  properties: {
    intent: {
      type: 'string',
      enum: [
        'SEND_PAYMENT',
        'CHECK_BALANCE',
        'RECEIVE_PAYMENT',
        'GET_SPENDING_SUMMARY',
        'GET_TRANSACTION_HISTORY',
        'SWAP',
        'UNKNOWN',
      ],
    },
    amount: { type: ['number', 'null'] },
    currency: { type: ['string', 'null'] },
    recipient: { type: ['string', 'null'] },
    timeframe: { type: ['string', 'null'] },
    limit: { type: ['integer', 'null'] },
    purpose: { type: ['string', 'null'] },
    target_layer: {
      type: ['string', 'null'],
      enum: ['RGB_LN', 'BTC_LN', 'ONCHAIN', null],
    },
  },
  required: [
    'intent',
    'amount',
    'currency',
    'recipient',
    'timeframe',
    'limit',
    'purpose',
    'target_layer',
  ],
  additionalProperties: false,
};

const systemPrompt = `
You are METEVO, a cryptocurrency wallet intent parser.
Extract the user's intent and parameters.
Return only valid JSON.
Never invent amounts, recipients, purposes, or payment layers.
Use null for missing values.
Distinguish sending funds from requesting funds.
Do not confuse swapping with sending.
If the request does not match any intent, return UNKNOWN.
/no_think
`.trim();

let modelId: string | null = null;
let loading: Promise<string> | null = null;

/**
 * The QVAC worker outlives a JS reload and model ids are derived from source
 * and config: a reloaded app can be told the model is already registered.
 */
const ALREADY_REGISTERED = /Model with ID "([0-9a-f]+)" is already registered/;

/** Single-flight load: overlapping turns share one loadModel call. */
function loadOnce(load: () => Promise<string>): Promise<string> {
  if (modelId !== null) {
    return Promise.resolve(modelId);
  }
  loading ??= load()
    .catch((cause) => {
      const registered = cause instanceof Error ? ALREADY_REGISTERED.exec(cause.message)?.[1] : undefined;
      if (registered === undefined) {
        throw cause;
      }
      return registered;
    })
    .then((loaded) => {
      modelId = loaded;
      return loaded;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The Vulkan backend crashes while loading Qwen on some phones (Doogee T40
 * Pro, null pointer in libqvac-ggml-vulkan); a 0.6B model runs fine on the CPU. */
const CPU_ONLY = { device: 'cpu', gpu_layers: 0 } as const;

/**
 * The Qwen weights load from a sideloaded local file when one is
 * provisioned (files/models/qwen/<name>), and from the QVAC registry
 * otherwise. Local-first keeps the demo independent of the registry hub,
 * which is not reachable from every network.
 */
export async function initializeQwen(
  onProgress?: (progress: ModelDownloadProgress) => void,
): Promise<void> {
  if (modelId !== null) {
    return;
  }

  const localFile = ENV.EXPO_PUBLIC_QVAC_LLM_MODEL_FILE;
  const localPath = localFile ? localModelPath('qwen', localFile) : null;
  if (localPath !== null) {
    console.log('[metevo] qwen loads from the sideloaded file:', localFile);
    await loadOnce(() =>
      loadModel({
        modelSrc: localPath,
        modelType: 'llamacpp-completion',
        modelConfig: CPU_ONLY,
      }),
    );
    return;
  }

  await loadOnce(() =>
    loadModel({
      modelSrc: QWEN3_600M_INST_Q4,
      modelConfig: CPU_ONLY,
      onProgress,
    }),
  );
}

/** Loads Qwen from an explicit local model file (sideloaded or downloaded
 * by the runtime). The runtime owns the model's lifecycle state. */
export async function loadQwenModel(modelSrc: string): Promise<string> {
  return loadOnce(() =>
    loadModel({
      modelSrc,
      modelType: 'llamacpp-completion',
      modelConfig: CPU_ONLY,
    }),
  );
}

/** Frees the loaded Qwen weights (memory-pressure support). */
export async function releaseQwenModel(): Promise<void> {
  if (loading !== null) {
    await loading.catch(() => undefined);
  }
  if (modelId === null) {
    return;
  }
  await unloadModel({ modelId });
  modelId = null;
}

export interface WalletInstruction {
  intent:
    | 'SEND_PAYMENT'
    | 'CHECK_BALANCE'
    | 'RECEIVE_PAYMENT'
    | 'GET_SPENDING_SUMMARY'
    | 'GET_TRANSACTION_HISTORY'
    | 'SWAP'
    | 'UNKNOWN';
  amount: number | null;
  currency: string | null;
  recipient: string | null;
  timeframe: string | null;
  limit: number | null;
  purpose: string | null;
  target_layer: 'RGB_LN' | 'BTC_LN' | 'ONCHAIN' | null;
}

export async function parseWalletInstruction(userText: string): Promise<WalletInstruction> {
  await initializeQwen();

  if (modelId === null) {
    throw new Error('Qwen model is not loaded');
  }

  const run = completion({
    modelId,
    history: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userText },
    ],
    stream: false,
    responseFormat: {
      type: 'json_schema',
      json_schema: {
        name: 'wallet_instruction',
        schema: walletSchema,
      },
    },
  });

  const result = await run.final;
  return JSON.parse(result.contentText.trim()) as WalletInstruction;
}
