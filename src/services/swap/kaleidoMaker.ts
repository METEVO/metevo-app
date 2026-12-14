import { z } from 'zod';

/** The public/local KaleidoSwap maker API. The same client works against the
 * regtest harness and the signet maker: only the base URL changes. */
export interface KaleidoMakerConfig {
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface KaleidoMarketAsset {
  ticker: string;
  assetId: string;
  precision: number;
}

export interface KaleidoQuote {
  rfqId: string;
  assetId: string;
  /** Sats the swap transfers before the node's minimum HTLC fee. */
  sats: number;
  /** Sats actually debited by the node, including its minimum swap HTLC. */
  paySats: number;
  /** Raw asset units the taker receives. */
  assetAmount: number;
  /** Raw fee, when the maker reports it. */
  feeAssetAmount: number | null;
  expiresAt: number;
}

export interface KaleidoSwapInit {
  swapstring: string;
  paymentHash: string;
}

const assetSchema = z
  .object({
    ticker: z.string(),
    asset_id: z.string().min(1),
    precision: z.number().int().min(0).max(18),
  })
  .passthrough();

const assetsResponseSchema = z.object({ assets: z.array(assetSchema) }).passthrough();

const legSchema = z
  .object({
    asset_id: z.string().min(1),
    amount: z.number().int(),
    layer: z.string().optional(),
    precision: z.number().int().optional(),
  })
  .passthrough();

const quoteResponseSchema = z
  .object({
    rfq_id: z.string().min(1),
    from_asset: legSchema,
    to_asset: legSchema,
    fee: z
      .object({ final_fee: z.number().int().min(0) })
      .passthrough()
      .optional(),
    expires_at: z.number().int().positive(),
  })
  .passthrough();

const initResponseSchema = z
  .object({
    swapstring: z.string().min(1),
    payment_hash: z.string().regex(/^[0-9a-f]{64}$/i),
  })
  .passthrough();

const statusResponseSchema = z
  .object({ status: z.string().optional(), payment_hash: z.string().optional() })
  .passthrough();

export class KaleidoMakerError extends Error {
  constructor(readonly endpoint: string, readonly status: number, message: string) {
    super(`${endpoint} failed (http ${status}): ${message}`);
    this.name = 'KaleidoMakerError';
  }
}

const BTC_ASSET_ID = 'btc';
/** Upper bound on the RLN node's minimum swap HTLC overhead added to from_asset.amount. */
const MAX_NODE_HTLC_OVERHEAD_MSAT = 10_000_000;

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('swap maker URL must be http(s)');
  }
  return trimmed;
}

export function isValidSwapString(
  swapstring: string,
  fromAmountMsat: number,
  toAmount: number,
  toAssetId: string,
  paymentHash: string,
): boolean {
  const parts = swapstring.split('/');
  if (parts.length !== 6) return false;
  const [from, fromAsset, to, toAsset, , hash] = parts;
  return (
    /^\d+$/.test(from) &&
    Number(from) === fromAmountMsat &&
    fromAsset.toLowerCase() === BTC_ASSET_ID &&
    /^\d+$/.test(to) &&
    Number(to) === toAmount &&
    toAsset === toAssetId &&
    hash === paymentHash
  );
}

export function createKaleidoMakerClient(config: KaleidoMakerConfig) {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? 15_000;

  async function call<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${endpoint}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new KaleidoMakerError(endpoint, response.status, text.slice(0, 200));
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new KaleidoMakerError(endpoint, response.status, 'invalid JSON');
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new KaleidoMakerError(endpoint, response.status, 'unexpected response shape');
      }
      return parsed.data;
    } catch (cause) {
      if (cause instanceof KaleidoMakerError) throw cause;
      throw new KaleidoMakerError(
        endpoint,
        0,
        cause instanceof Error ? cause.message : 'network error',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async listAssets(): Promise<KaleidoMarketAsset[]> {
      const response = await call('GET', '/market/assets', assetsResponseSchema);
      return response.assets.map((asset) => ({
        ticker: asset.ticker,
        assetId: asset.asset_id,
        precision: asset.precision,
      }));
    },

    async quote(assetId: string, sats: number): Promise<KaleidoQuote> {
      if (!Number.isSafeInteger(sats) || sats <= 0) {
        throw new Error('swap amount must be a positive whole number of sats');
      }
      const amountMsat = sats * 1000;
      const response = await call('POST', '/market/quote', quoteResponseSchema, {
        from_asset: { asset_id: 'BTC', layer: 'BTC_LN', amount: amountMsat },
        to_asset: { asset_id: assetId, layer: 'RGB_LN' },
      });
      const paySats = response.from_asset.amount / 1000;
      const overheadMsat = response.from_asset.amount - amountMsat;
      if (
        response.from_asset.asset_id.toLowerCase() !== BTC_ASSET_ID ||
        !Number.isSafeInteger(response.from_asset.amount) ||
        overheadMsat < 0 ||
        overheadMsat > MAX_NODE_HTLC_OVERHEAD_MSAT ||
        response.from_asset.amount % 1000 !== 0 ||
        !Number.isSafeInteger(paySats) ||
        response.to_asset.asset_id !== assetId ||
        !Number.isSafeInteger(response.to_asset.amount) ||
        response.to_asset.amount <= 0
      ) {
        throw new Error('the maker quoted different swap terms');
      }
      const expiresAt = response.expires_at * 1000;
      if (expiresAt <= Date.now()) {
        throw new Error('the maker returned an expired quote');
      }
      return {
        rfqId: response.rfq_id,
        assetId,
        sats,
        paySats,
        assetAmount: response.to_asset.amount,
        feeAssetAmount: response.fee?.final_fee ?? null,
        expiresAt,
      };
    },

    async init(quote: KaleidoQuote): Promise<KaleidoSwapInit> {
      if (quote.expiresAt <= Date.now()) {
        throw new Error('the quote expired');
      }
      const response = await call('POST', '/swaps/init', initResponseSchema, {
        rfq_id: quote.rfqId,
        from_asset: BTC_ASSET_ID,
        from_amount: quote.paySats * 1000,
        to_asset: quote.assetId,
        to_amount: quote.assetAmount,
      });
      if (!isValidSwapString(
        response.swapstring,
        quote.sats * 1000,
        quote.assetAmount,
        quote.assetId,
        response.payment_hash,
      )) {
        throw new Error('the maker swapstring does not match the reviewed quote');
      }
      return { swapstring: response.swapstring, paymentHash: response.payment_hash };
    },

    async execute(init: KaleidoSwapInit, takerPubkey: string): Promise<void> {
      await call('POST', '/swaps/execute', z.unknown(), {
        swapstring: init.swapstring,
        taker_pubkey: takerPubkey,
        payment_hash: init.paymentHash,
      });
    },

    async status(paymentHash: string): Promise<string> {
      const response = await call('POST', '/swaps/atomic/status', statusResponseSchema, {
        payment_hash: paymentHash,
      });
      return (response.status ?? 'unknown').toLowerCase();
    },
  };
}
