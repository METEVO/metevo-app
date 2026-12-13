#!/usr/bin/env node
/**
 * Read-only Mutinynet (signetcustom) readiness check for the M1 runbook
 * (docs/testing/mutinynet-m1.md).
 *
 * Checks the KaleidoSwap maker (USDT asset id, precision, network, maker node
 * identity) and each local rgb-lightning-node (network, chain height against
 * the Mutinynet Esplora, USDT known to the wallet, colorable UTXOs, a usable
 * channel carrying USDT). Only GET calls and read-only POSTs are sent; every
 * POST that could sync passes skip_sync: true.
 *
 * Usage:
 *   node scripts/mutinynet-check.cjs [--node URL]... [--maker URL] [--esplora URL]
 *   NODE_URL=http://127.0.0.1:3001,http://127.0.0.1:3002 node scripts/mutinynet-check.cjs
 *   RLN_TOKEN=<biscuit> node scripts/mutinynet-check.cjs --node http://127.0.0.1:3001
 *
 * Exit code: 0 when no check failed, 1 when at least one did, 2 on bad usage.
 */

const DEFAULT_MAKER_URL = 'https://api.signet.kaleidoswap.com';
const DEFAULT_ESPLORA_URL = 'https://esplora.signet.kaleidoswap.com';
const DEFAULT_NODE_URL = 'http://127.0.0.1:3001';
const DEFAULT_TIMEOUT_MS = 20_000;
const EXPECTED_TICKER = 'USDT';
const EXPECTED_PRECISION = 6;
const EXPECTED_MAKER_NETWORK = 'signetcustom';
const EXPECTED_NODE_NETWORK = 'SignetCustom';
const MAX_HEIGHT_LAG_BLOCKS = 3;
const ALL_ASSET_SCHEMAS = ['Nia', 'Uda', 'Cfa', 'Ifa'];

const USAGE = [
  'Usage: node scripts/mutinynet-check.cjs [options]',
  '',
  'Options:',
  '  --node URL       rgb-lightning-node REST URL; repeat for each node',
  '                   (default: NODE_URL env, comma-separated, else ' + DEFAULT_NODE_URL + ')',
  '  --maker URL      KaleidoSwap maker base URL (default: ' + DEFAULT_MAKER_URL + ')',
  '  --esplora URL    Mutinynet Esplora used for the chain tip (default: ' + DEFAULT_ESPLORA_URL + ')',
  '  --asset-id ID    expected USDT asset id; must match the maker (default: read from the maker)',
  '  --timeout MS     per-request timeout (default: ' + DEFAULT_TIMEOUT_MS + ')',
  '  --maker-only     skip the node checks',
  '  -h, --help       show this help',
  '',
  'Environment:',
  '  RLN_TOKEN        bearer token sent to the nodes when they run with authentication',
  '                   (never printed)',
].join('\n');

class UsageError extends Error {}

function parseArgs(argv) {
  const options = {
    nodeUrls: [],
    makerUrl: DEFAULT_MAKER_URL,
    esploraUrl: DEFAULT_ESPLORA_URL,
    expectedAssetId: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    makerOnly: false,
    help: false,
  };
  const valueAfter = (index, flag) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new UsageError(flag + ' needs a value');
    }
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '-h':
      case '--help':
        options.help = true;
        break;
      case '--node':
        options.nodeUrls.push(valueAfter(index, arg));
        index += 1;
        break;
      case '--maker':
        options.makerUrl = valueAfter(index, arg);
        index += 1;
        break;
      case '--esplora':
        options.esploraUrl = valueAfter(index, arg);
        index += 1;
        break;
      case '--asset-id':
        options.expectedAssetId = valueAfter(index, arg);
        index += 1;
        break;
      case '--timeout': {
        const timeoutMs = Number(valueAfter(index, arg));
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
          throw new UsageError('--timeout must be a positive integer (ms)');
        }
        options.timeoutMs = timeoutMs;
        index += 1;
        break;
      }
      case '--maker-only':
        options.makerOnly = true;
        break;
      default:
        throw new UsageError('unknown argument: ' + arg);
    }
  }
  if (options.nodeUrls.length === 0) {
    const fromEnv = (process.env.NODE_URL ?? '')
      .split(',')
      .map((url) => url.trim())
      .filter((url) => url.length > 0);
    options.nodeUrls = fromEnv.length > 0 ? fromEnv : [DEFAULT_NODE_URL];
  }
  options.makerUrl = options.makerUrl.replace(/\/+$/, '');
  options.esploraUrl = options.esploraUrl.replace(/\/+$/, '');
  options.nodeUrls = options.nodeUrls.map((url) => url.replace(/\/+$/, ''));
  return options;
}

const results = { pass: 0, fail: 0, warn: 0 };

function report(status, label, detail) {
  results[status.toLowerCase()] += 1;
  console.log(status.padEnd(4) + '  ' + label + (detail ? ' - ' + detail : ''));
}
const pass = (label, detail) => report('PASS', label, detail);
const fail = (label, detail) => report('FAIL', label, detail);
const warn = (label, detail) => report('WARN', label, detail);

function describeError(cause) {
  if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') return 'timed out';
  const reason = cause?.cause?.code ?? cause?.cause?.message;
  return reason ? cause.message + ' (' + reason + ')' : String(cause?.message ?? cause);
}

async function requestJson(url, { method = 'GET', body, bearerToken, timeoutMs }) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearerToken) headers.Authorization = 'Bearer ' + bearerToken;
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const message = json?.error ?? json?.detail ?? text.slice(0, 160);
    throw new Error('HTTP ' + response.status + (message ? ': ' + message : ''));
  }
  return json ?? text;
}

async function checkMaker(options) {
  console.log('\n== Maker ' + options.makerUrl);
  let usdtAssetId = null;
  try {
    const market = await requestJson(options.makerUrl + '/api/v1/market/assets', options);
    const assets = Array.isArray(market?.assets) ? market.assets : [];
    if (market?.network === EXPECTED_MAKER_NETWORK) {
      pass('maker network', market.network);
    } else {
      fail('maker network', 'expected ' + EXPECTED_MAKER_NETWORK + ', got ' + market?.network);
    }
    const usdt = assets.find((asset) => asset.ticker === EXPECTED_TICKER);
    if (!usdt) {
      fail('maker lists ' + EXPECTED_TICKER, 'tickers: ' + assets.map((asset) => asset.ticker).join(', '));
    } else {
      usdtAssetId = usdt.asset_id;
      pass('maker lists ' + EXPECTED_TICKER, usdt.asset_id + ' (' + usdt.name + ')');
      if (usdt.precision === EXPECTED_PRECISION) {
        pass(EXPECTED_TICKER + ' precision', String(usdt.precision));
      } else {
        fail(EXPECTED_TICKER + ' precision', 'expected ' + EXPECTED_PRECISION + ', got ' + usdt.precision);
      }
      const layers = usdt.supported_layers ?? [];
      if (layers.includes('RGB_LN')) {
        pass(EXPECTED_TICKER + ' on Lightning', layers.join(', '));
      } else {
        fail(EXPECTED_TICKER + ' on Lightning', 'RGB_LN missing from ' + JSON.stringify(layers));
      }
      if (usdt.is_active === false) fail(EXPECTED_TICKER + ' active', 'maker marks it inactive');
    }
  } catch (cause) {
    fail('maker /api/v1/market/assets', describeError(cause));
  }

  if (options.expectedAssetId !== null) {
    if (usdtAssetId === options.expectedAssetId) {
      pass('--asset-id matches the maker');
    } else {
      fail('--asset-id matches the maker', 'maker has ' + usdtAssetId);
    }
  }

  let makerNode = null;
  try {
    const nodeinfo = await requestJson(options.makerUrl + '/api/v1/swaps/nodeinfo', options);
    if (typeof nodeinfo?.pubkey === 'string') {
      makerNode = nodeinfo;
      pass('maker node identity', nodeinfo.pubkey + (nodeinfo.network ? ' on ' + nodeinfo.network : ''));
    } else {
      warn('maker node identity', 'no pubkey in /api/v1/swaps/nodeinfo');
    }
  } catch (cause) {
    warn(
      'maker node identity',
      '/api/v1/swaps/nodeinfo ' + describeError(cause) + '; channel setup with the maker is blocked until it answers',
    );
  }
  return { usdtAssetId: options.expectedAssetId ?? usdtAssetId, makerNode };
}

async function readEsploraTip(options) {
  try {
    const height = Number(await requestJson(options.esploraUrl + '/blocks/tip/height', options));
    return Number.isInteger(height) ? height : null;
  } catch (cause) {
    warn('esplora tip', describeError(cause));
    return null;
  }
}

function listAllAssets(listAssetsResponse) {
  return ['nia', 'uda', 'cfa', 'ifa'].flatMap((schema) => listAssetsResponse?.[schema] ?? []);
}

async function checkNode(nodeUrl, context, options) {
  console.log('\n== Node ' + nodeUrl);
  const call = (path, body) =>
    requestJson(nodeUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      bearerToken: process.env.RLN_TOKEN,
      timeoutMs: options.timeoutMs,
    });

  let nodeinfo;
  try {
    nodeinfo = await call('/nodeinfo');
    pass('node unlocked', 'pubkey ' + nodeinfo.pubkey);
  } catch (cause) {
    fail('node reachable and unlocked', '/nodeinfo ' + describeError(cause));
    return;
  }

  try {
    const networkinfo = await call('/networkinfo');
    if (networkinfo.network === EXPECTED_NODE_NETWORK) {
      pass('node network', networkinfo.network);
    } else {
      fail('node network', 'expected ' + EXPECTED_NODE_NETWORK + ', got ' + networkinfo.network);
    }
    if (context.esploraTip === null) {
      warn('node height', String(networkinfo.height) + ' (esplora tip unknown)');
    } else {
      const lag = context.esploraTip - networkinfo.height;
      const detail = 'node ' + networkinfo.height + ', esplora ' + context.esploraTip;
      if (lag <= MAX_HEIGHT_LAG_BLOCKS) pass('node synced', detail);
      else fail('node synced', detail + ' (' + lag + ' blocks behind)');
    }
  } catch (cause) {
    fail('node /networkinfo', describeError(cause));
  }

  try {
    const balance = await call('/btcbalance', { skip_sync: true });
    const vanilla = balance.vanilla?.spendable ?? 0;
    const colored = balance.colored?.spendable ?? 0;
    const detail = 'vanilla ' + vanilla + ' sat, colored ' + colored + ' sat spendable';
    if (vanilla + colored > 0) pass('on-chain BTC', detail);
    else fail('on-chain BTC', detail + '; fund /address from https://faucet.mutinynet.com');
  } catch (cause) {
    fail('node /btcbalance', describeError(cause));
  }

  try {
    const { unspents = [] } = await call('/listunspents', { settled_only: false, skip_sync: true });
    const colorable = unspents.filter((unspent) => unspent.utxo?.colorable);
    const free = colorable.filter(
      (unspent) => (unspent.rgb_allocations ?? []).length === 0 && (unspent.pending_blinded ?? 0) === 0,
    );
    const detail = colorable.length + ' colorable, ' + free.length + ' free';
    if (free.length > 0) pass('colorable UTXOs', detail);
    else fail('colorable UTXOs', detail + '; run POST /createutxos');
  } catch (cause) {
    fail('node /listunspents', describeError(cause));
  }

  const usdtAssetId = context.usdtAssetId;
  if (usdtAssetId === null) {
    fail(EXPECTED_TICKER + ' checks on node', 'no asset id from the maker or --asset-id');
  } else {
    try {
      const known = listAllAssets(await call('/listassets', { filter_asset_schemas: ALL_ASSET_SCHEMAS }))
        .find((asset) => asset.asset_id === usdtAssetId);
      if (known) {
        const balance = known.balance ?? {};
        pass(
          EXPECTED_TICKER + ' known to the node',
          'offchain outbound ' + (balance.offchain_outbound ?? 0) + ', inbound ' + (balance.offchain_inbound ?? 0) +
            ', on-chain spendable ' + (balance.spendable ?? 0) + ' (raw units, precision ' + known.precision + ')',
        );
      } else {
        fail(EXPECTED_TICKER + ' known to the node', usdtAssetId + ' not in /listassets (no channel or transfer yet)');
      }
    } catch (cause) {
      fail('node /listassets', describeError(cause));
    }
  }

  try {
    const { channels = [] } = await call('/listchannels');
    const usdtChannels = channels.filter((channel) => usdtAssetId !== null && channel.asset_id === usdtAssetId);
    const usableUsdtChannels = usdtChannels.filter((channel) => channel.is_usable);
    const summary = usdtChannels
      .map((channel) =>
        channel.peer_pubkey.slice(0, 12) + '… ' + channel.status + (channel.is_usable ? ' usable' : ' not usable') +
          ', ' + EXPECTED_TICKER + ' local ' + (channel.asset_local_amount ?? 0) + ' / remote ' + (channel.asset_remote_amount ?? 0),
      )
      .join('; ');
    if (usableUsdtChannels.length > 0) {
      pass('usable ' + EXPECTED_TICKER + ' channel', summary);
    } else {
      fail(
        'usable ' + EXPECTED_TICKER + ' channel',
        (channels.length + ' channel(s), ' + usdtChannels.length + ' carry ' + EXPECTED_TICKER) + (summary ? ': ' + summary : ''),
      );
    }
    if (context.makerNode && !channels.some((channel) => channel.peer_pubkey === context.makerNode.pubkey)) {
      warn('channel with the maker', 'none open with ' + context.makerNode.pubkey);
    }
  } catch (cause) {
    fail('node /listchannels', describeError(cause));
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (cause) {
    if (cause instanceof UsageError) {
      console.error(cause.message + '\n\n' + USAGE);
      process.exit(2);
    }
    throw cause;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  if (typeof fetch !== 'function') {
    console.error('This script needs Node 18 or newer (global fetch).');
    process.exit(2);
  }

  const maker = await checkMaker(options);
  if (!options.makerOnly) {
    const context = { ...maker, esploraTip: await readEsploraTip(options) };
    for (const nodeUrl of options.nodeUrls) {
      await checkNode(nodeUrl, context, options);
    }
  }

  console.log('\n' + results.pass + ' passed, ' + results.fail + ' failed, ' + results.warn + ' warnings');
  process.exitCode = results.fail > 0 ? 1 : 0;
}

main().catch((cause) => {
  console.error('Unexpected error: ' + describeError(cause));
  process.exit(1);
});
