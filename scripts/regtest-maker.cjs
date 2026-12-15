#!/usr/bin/env node
/**
 * Minimal regtest KaleidoSwap-compatible maker for METEVO development.
 *
 * It exposes the same market/atomic endpoints the app uses against the public
 * maker, and forwards the swap to an rgb-lightning-node that holds the asset:
 *
 *   maker node (env MAKER_NODE_URL)  <-- this server -->  app / taker node
 *
 * Not for production. No authentication unless MAKER_NODE_TOKEN is set for the
 * node; bind it to the test host only.
 */
const http = require('http');

const MAKER_NODE_URL = (process.env.MAKER_NODE_URL ?? 'http://127.0.0.1:3111').replace(/\/+$/, '');
const MAKER_NODE_TOKEN = process.env.MAKER_NODE_TOKEN ?? '';
const PORT = Number(process.env.MAKER_API_PORT ?? 9090);
const ASSET_ID = process.env.MAKER_ASSET_ID ?? '';
const ASSET_TICKER = process.env.MAKER_ASSET_TICKER ?? 'USDT';
const DEFAULT_ASSET_PRECISION = ASSET_TICKER.toUpperCase() === 'USDT' ? 6 : 8;
const ASSET_PRECISION = Number(
  process.env.MAKER_ASSET_PRECISION !== undefined && process.env.MAKER_ASSET_PRECISION !== ''
    ? process.env.MAKER_ASSET_PRECISION
    : DEFAULT_ASSET_PRECISION,
);
const MAKER_NETWORK = process.env.MAKER_NETWORK?.trim().toLowerCase() || '';
const ASSET_PER_SAT = Number(process.env.MAKER_ASSET_PER_SAT ?? 100000);
const HTLC_MIN_MSAT = Number(process.env.MAKER_HTLC_MIN_MSAT ?? 3_000_000);
const QUOTE_TTL_MS = 60_000;
const TIMEOUT_SEC = 3600;

if (!ASSET_ID) {
  console.error('Set MAKER_ASSET_ID to the RGB asset the maker node holds.');
  process.exit(1);
}

const quotes = new Map();
const inits = new Map();
let cachedNetwork = MAKER_NETWORK || null;

async function nodeCall(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${MAKER_NODE_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...(MAKER_NODE_TOKEN ? { Authorization: `Bearer ${MAKER_NODE_TOKEN}` } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      throw new Error(`node returned non-JSON (${response.status})`);
    }
    if (!response.ok) {
      throw new Error(`node ${path} failed (${response.status}): ${json?.name ?? text.slice(0, 120)}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveNetwork() {
  if (cachedNetwork !== null) return cachedNetwork;
  try {
    const info = await nodeCall('GET', '/networkinfo', null);
    const network = typeof info?.network === 'string' ? info.network.trim().toLowerCase() : '';
    if (network.length > 0) {
      cachedNetwork = network;
      return cachedNetwork;
    }
  } catch {
    // Fall back to regtest if /networkinfo is unavailable.
  }
  return 'regtest';
}

async function listAssets() {
  const response = await nodeCall('POST', '/listassets', { filter_asset_schemas: ['Nia'] });
  const nia = Array.isArray(response?.nia) ? response.nia : [];
  const assets = nia.map((asset) => ({
    ticker: asset.ticker,
    asset_id: asset.asset_id,
    name: asset.name ?? asset.ticker,
    precision: asset.precision,
    protocol_ids: { RGB: asset.asset_id },
    media: null,
    issued_supply: asset.issued_supply ?? null,
    timestamp: asset.timestamp ?? null,
    endpoints: [],
    is_active: true,
    added_at: asset.added_at ?? null,
    supported_layers: ['RGB_L1', 'RGB_LN'],
  }));
  if (!assets.some((asset) => asset.asset_id === ASSET_ID)) {
    assets.push({
      ticker: ASSET_TICKER,
      asset_id: ASSET_ID,
      name: ASSET_TICKER,
      precision: ASSET_PRECISION,
      protocol_ids: { RGB: ASSET_ID },
      media: null,
      issued_supply: null,
      timestamp: null,
      endpoints: [],
      is_active: true,
      added_at: null,
      supported_layers: ['RGB_L1', 'RGB_LN'],
    });
  }
  return assets;
}

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
  });
  response.end(payload);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const path = url.pathname.replace(/^\/api\/v1/, '');
  try {
    if (request.method === 'GET' && path === '/market/assets') {
      const [assets, network] = await Promise.all([listAssets(), resolveNetwork()]);
      return json(response, 200, { assets, network, total: assets.length, limit: 50, offset: 0, timestamp: Date.now() });
    }
    if (request.method === 'GET' && path === '/market/pairs') {
      const network = await resolveNetwork();
      return json(response, 200, {
        pairs: [{
          id: 'btc-asset',
          base: { ticker: 'BTC', asset_id: 'BTC', name: 'Bitcoin', precision: 11, protocol_ids: { BTC: 'BTC' }, endpoints: [{ layer: 'BTC_LN', min_amount: 1000, max_amount: 100_000_000, is_active: true }] },
          quote: { ticker: ASSET_TICKER, asset_id: ASSET_ID, name: ASSET_TICKER, precision: ASSET_PRECISION, protocol_ids: { RGB: ASSET_ID }, endpoints: [{ layer: 'RGB_LN', min_amount: 1, max_amount: 1_000_000_000, is_active: true }] },
          routes: [{ from_layer: 'BTC_LN', to_layer: 'RGB_LN' }],
          is_active: true,
          ticker: `BTC/${ASSET_TICKER}`,
          base_asset: 'BTC',
          base_asset_id: 'BTC',
          quote_asset: ASSET_TICKER,
          quote_asset_id: ASSET_ID,
        }],
        network,
      });
    }
    if (request.method === 'POST' && path === '/market/pairs/routes') {
      return json(response, 200, { routes: [{ from_layer: 'BTC_LN', to_layer: 'RGB_LN' }] });
    }
    if (request.method === 'POST' && path === '/market/quote') {
      const body = await readBody(request);
      const fromAmountMsat = Number(body?.from_asset?.amount);
      if (!Number.isSafeInteger(fromAmountMsat) || fromAmountMsat <= 0) {
        return json(response, 422, { detail: 'from_asset.amount must be a positive integer msat' });
      }
      const sats = Math.floor(fromAmountMsat / 1000);
      if (sats <= 0) return json(response, 422, { detail: 'amount is below one sat' });
      const assetAmount = Math.floor(sats * ASSET_PER_SAT);
      if (assetAmount <= 0) return json(response, 422, { detail: 'amount is below one asset unit' });
      const payMsat = sats * 1000 + HTLC_MIN_MSAT;
      const rfqId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const expiresAt = Date.now() + QUOTE_TTL_MS;
      quotes.set(rfqId, { sats, payMsat, assetAmount, expiresAt });
      return json(response, 200, {
        rfq_id: rfqId,
        from_asset: { asset_id: 'BTC', name: 'Bitcoin', ticker: 'BTC', layer: 'BTC_LN', amount: payMsat, precision: 11 },
        to_asset: { asset_id: ASSET_ID, name: ASSET_TICKER, ticker: ASSET_TICKER, layer: 'RGB_LN', amount: assetAmount, precision: ASSET_PRECISION },
        price: Math.round(payMsat / assetAmount),
        fee: { base_fee: 0, variable_fee: 0, fee_rate: 0, final_fee: 0, fee_asset: ASSET_ID, fee_asset_precision: ASSET_PRECISION },
        timestamp: Math.floor(Date.now() / 1000),
        expires_at: Math.floor(expiresAt / 1000),
      });
    }
    if (request.method === 'POST' && path === '/swaps/init') {
      const body = await readBody(request);
      const quote = quotes.get(String(body?.rfq_id));
      if (!quote || quote.expiresAt <= Date.now()) {
        return json(response, 409, { detail: 'quote expired or unknown' });
      }
      if (Number(body?.to_amount) !== quote.assetAmount || Number(body?.from_amount) !== quote.payMsat) {
        return json(response, 400, { detail: 'terms do not match the quote' });
      }
      const init = await nodeCall('POST', '/makerinit', {
        qty_from: quote.sats * 1000,
        qty_to: quote.assetAmount,
        from_asset: null,
        to_asset: ASSET_ID,
        timeout_sec: TIMEOUT_SEC,
      });
      inits.set(init.payment_hash, { ...init, quote });
      return json(response, 200, { swapstring: init.swapstring, payment_hash: init.payment_hash });
    }
    if (request.method === 'POST' && path === '/swaps/execute') {
      const body = await readBody(request);
      const init = inits.get(String(body?.payment_hash));
      if (!init || init.swapstring !== body?.swapstring) {
        return json(response, 404, { detail: 'unknown swap' });
      }
      await nodeCall('POST', '/makerexecute', {
        swapstring: init.swapstring,
        payment_secret: init.payment_secret,
        taker_pubkey: String(body?.taker_pubkey ?? ''),
      });
      return json(response, 200, { status: 'executing', payment_hash: init.payment_hash });
    }
    if (request.method === 'POST' && path === '/swaps/atomic/status') {
      const body = await readBody(request);
      const paymentHash = String(body?.payment_hash ?? '').toLowerCase();
      const swaps = await nodeCall('GET', '/listswaps', null);
      const all = [...(Array.isArray(swaps?.maker) ? swaps.maker : []), ...(Array.isArray(swaps?.taker) ? swaps.taker : [])];
      const swap = all.find((entry) => String(entry.payment_hash ?? '').toLowerCase() === paymentHash);
      return json(response, 200, {
        payment_hash: paymentHash,
        status: String(swap?.status ?? 'unknown').toLowerCase(),
      });
    }
    if (request.method === 'GET' && path === '/swaps/nodeinfo') {
      const info = await nodeCall('GET', '/nodeinfo', null);
      return json(response, 200, { pubkey: info.pubkey, network: info.network ?? 'Regtest' });
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' });
      return response.end();
    }
    return json(response, 404, { detail: 'not found' });
  } catch (cause) {
    return json(response, 500, { detail: cause instanceof Error ? cause.message : String(cause) });
  }
}

const server = http.createServer((request, response) => {
  void route(request, response);
});
server.listen(PORT, '0.0.0.0', () => {
  console.log(`regtest maker on http://0.0.0.0:${PORT} -> ${MAKER_NODE_URL}`);
  console.log(`asset ${ASSET_TICKER} ${ASSET_ID}, precision ${ASSET_PRECISION}, ${ASSET_PER_SAT} raw units per sat`);
});
