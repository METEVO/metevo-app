import WalletManagerRgbLightning from '@utexo/wdk-rgb-lightning';

// Payment-boundary guards live in their own runtime-agnostic module (the
// React Native app bundle imports them without pulling the WDK binding in).
import {
  assertPayableInvoice,
  assertRgbReceiveRequest,
  decodedInvoiceView,
  getPaymentStatus,
  MetevoPaymentStatus,
  PaymentValidationError,
  assertInvoiceMatchesReview,
  requireExpectedAssetId,
} from './paymentGuard';
import { TransferInfo } from './transferWatcher';

export {
  assertInvoiceMatchesReview,
  assertPayableInvoice,
  assertRgbReceiveRequest,
  decodedInvoiceView,
  getPaymentStatus,
  MetevoPaymentStatus,
  PaymentValidationError,
  requireExpectedAssetId,
};

export interface MetevoWalletConfig {
  network: 'regtest' | 'testnet' | 'signet' | 'mainnet';
  dataDir: string;
  ldkPeerListeningPort?: number;
  daemonListeningPort?: number;
  lspBaseUrl?: string;
  lspBearerToken?: string;
  bitcoindRpcHost: string;
  bitcoindRpcPort: number;
  bitcoindRpcUsername: string;
  bitcoindRpcPassword: string;
  indexerUrl: string;
  proxyEndpoint: string;
  vssUrl?: string;
  vssAllowHttp?: boolean;
  vssAllowEmptyRestore?: boolean;
  enableVirtualChannelsV0?: boolean;
  virtualPeerPubkeys?: string[];
}

export interface MetevoWallet {
  manager: WalletManagerRgbLightning;
  account: import('@utexo/wdk-rgb-lightning').WalletAccountRgbLightning;
}

export interface MetevoWalletStatus {
  pubkey: string | null;
  btcSpendableSat: number;
  usdmBaseUnits: number | null;
  usdmChannelReady: boolean;
  /** A USDm channel exists even when its peer is unreachable right now. */
  usdmChannelOpen: boolean;
  unlocked: boolean;
}

const DEFAULT_USDM_TICKER = 'USDM';

export async function createMetevoWallet(
  mnemonic: string,
  config: MetevoWalletConfig,
): Promise<MetevoWallet> {
  const manager = new WalletManagerRgbLightning(mnemonic, {
    network: config.network,
    dataDir: config.dataDir,
    enableVirtualChannelsV0: config.enableVirtualChannelsV0 ?? true,
    ...(config.virtualPeerPubkeys && config.virtualPeerPubkeys.length > 0
      ? { virtualPeerPubkeys: config.virtualPeerPubkeys }
      : {}),
    ldkPeerListeningPort: config.ldkPeerListeningPort,
    daemonListeningPort: config.daemonListeningPort,
    ...(config.lspBaseUrl ? { lspBaseUrl: config.lspBaseUrl } : {}),
    ...(config.lspBearerToken ? { lspBearerToken: config.lspBearerToken } : {}),
    ...(config.vssUrl ? { vssUrl: config.vssUrl } : {}),
    ...(config.vssAllowHttp === true ? { vssAllowHttp: true } : {}),
    vssAllowEmptyRestore: config.vssAllowEmptyRestore ?? false,
  });

  const account = await manager.getAccount(0);

  // A schemeless host:port is treated as Esplora. For an Electrum indexer give
  // an explicit tcp:// or ssl:// URL, which also selects BlockSync.
  const resolvedIndexerUrl = config.indexerUrl.includes('://')
    ? config.indexerUrl
    : `http://${config.indexerUrl}`;
  const useEsploraSync = resolvedIndexerUrl.startsWith('http://') || resolvedIndexerUrl.startsWith('https://');
  const ldkChainSync = useEsploraSync
    ? {
        mode: 'TransactionSync' as const,
        config: {
          indexer_url: resolvedIndexerUrl,
        },
      }
    : {
        mode: 'BlockSync' as const,
        config: {
          bitcoind_rpc_username: config.bitcoindRpcUsername,
          bitcoind_rpc_password: config.bitcoindRpcPassword,
          bitcoind_rpc_host: config.bitcoindRpcHost,
          bitcoind_rpc_port: config.bitcoindRpcPort,
        },
      };

  try {
    await account.unlock({
      ldk_chain_sync: ldkChainSync,
      indexer_url: resolvedIndexerUrl,
      proxy_endpoint: config.proxyEndpoint,
      announce_addresses: [],
      announce_alias: 'metevo-wallet',
    });
  } catch (error) {
    // Release native handles cleanly on failed unlock so a retry or
    // fail-closed error screen never leaves a wedged VLS/SQLite lock.
    try {
      await account.shutdown();
    } catch {
      /* best effort */
    }
    try {
      manager.dispose();
    } catch {
      /* best effort */
    }
    throw error;
  }

  return { manager, account };
}

export async function getMetevoWalletStatus(
  account: MetevoWallet['account'],
  usdmAssetId: string | null,
): Promise<MetevoWalletStatus> {
  const info = (await account.getNodeInfo()) as any;
  const balance = (await account.getBalanceDetails(false)) as any;
  const channels =
    typeof account.listChannels === 'function' ? ((await account.listChannels()) as any) : [];
  const list = Array.isArray(channels) ? channels : channels?.channels ?? [];

  let effectiveAssetId = usdmAssetId;
  if (!effectiveAssetId) {
    const withAsset = list.find((c: any) => typeof c?.asset_id === 'string' && c.asset_id.length > 0);
    if (withAsset) {
      effectiveAssetId = String(withAsset.asset_id);
    }
  }

  let usdmBaseUnits: number | null = null;
  let usdmChannelReady = false;
  let usdmChannelOpen = false;
  if (effectiveAssetId) {
    let onChain = 0;
    try {
      onChain = Number(await account.getTokenBalance(effectiveAssetId));
      if (!Number.isFinite(onChain)) {
        onChain = 0;
      }
    } catch {
      onChain = 0;
    }
    let offChain = 0;
    for (const c of list) {
      if ((c?.asset_id ?? null) === effectiveAssetId && c?.status !== 'Closing') {
        const localAmount = Number(c?.asset_local_amount ?? 0);
        if (Number.isFinite(localAmount)) {
          offChain += localAmount;
        }
      }
    }
    usdmBaseUnits = onChain + offChain;
    usdmChannelReady = list.some(
      (c: any) => c?.peer_pubkey && (c.is_usable ?? c.ready) === true &&
        (c.asset_id ?? null) === effectiveAssetId,
    );
    // A channel still confirming on-chain ("Opening") is not unreachable:
    // keep the UI on "Opening your channel…" until it has opened at least once.
    usdmChannelOpen = list.some(
      (c: any) =>
        (c?.asset_id ?? null) === effectiveAssetId &&
        c?.status !== 'Closing' &&
        c?.status !== 'Opening',
    );
  }

  let lnBtcSpendableSat = 0;
  for (const c of list) {
    if (!c?.asset_id && c?.status !== 'Closing' && (c?.is_usable ?? c?.ready) === true) {
      const msat = Number(c?.outbound_balance_msat ?? 0);
      if (Number.isFinite(msat) && msat > 0) {
        lnBtcSpendableSat += Math.floor(msat / 1000);
      }
    }
  }
  const onChainBtcSat = Number(balance?.vanilla?.spendable ?? 0);

  return {
    pubkey: info?.pubkey ?? null,
    btcSpendableSat: (Number.isFinite(onChainBtcSat) ? onChainBtcSat : 0) + lnBtcSpendableSat,
    usdmBaseUnits,
    usdmChannelReady,
    usdmChannelOpen,
    unlocked: true,
  };
}

export async function ensureColorableUtxos(
  account: MetevoWallet['account'],
  options: { num?: number; sizeSat?: number; feeRate?: number } = {},
): Promise<void> {
  const num = options.num ?? 2;
  const sizeSat = options.sizeSat ?? 30050;
  const feeRate = options.feeRate ?? 2;
  try {
    await account.createUtxos({ up_to: true, num, size: sizeSat, fee_rate: feeRate, skip_sync: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('Allocations already available') || message.includes('AllocationsAlreadyAvailable')) {
      return;
    }
    throw error;
  }
}

export async function createUsdmReceiveInvoice(
  account: MetevoWallet['account'],
  options: { assetId: string | null; amountBaseUnits: number | null; durationSeconds?: number },
): Promise<{ invoice: string; kind: 'blind' | 'witness'; recipientId?: string }> {
  const aware = options.assetId !== null;
  const request: Record<string, unknown> = {
    min_confirmations: 1,
    witness: aware,
    duration_seconds: options.durationSeconds ?? 3600,
  };
  if (aware) {
    request.asset_id = options.assetId;
    if (options.amountBaseUnits !== null) {
      request.assignment_kind = 'Fungible';
      request.assignment_amount = options.amountBaseUnits;
    }
  }
  const response = (await account.createRgbInvoice(request)) as any;
  const invoice = response?.invoice;
  if (typeof invoice !== 'string' || invoice.length === 0) {
    throw new Error('createRgbInvoice returned no invoice');
  }
  return { invoice, kind: aware ? 'witness' : 'blind', ...(typeof response?.recipient_id === 'string' ? { recipientId: response.recipient_id } : {}) };
}

/**
 * Advance the node's RGB transfer state machine and report the current
 * transfer list for the asset. The node requires periodic refreshTransfers
 * calls to progress pending transfers (incoming and outgoing); the
 * settlement watcher polls this until a transfer is Settled/Failed.
 *
 * Transfer entries come back untyped from the binding; only the verified
 * fields are mapped, unknown shapes are skipped instead of guessed.
 */
export async function refreshWalletTransfers(
  account: MetevoWallet['account'],
  assetId: string | null,
): Promise<TransferInfo[]> {
  // skip_sync=false keeps the node honest about on-chain state before it
  // settles transfers; filter=[] refreshes every pending transfer.
  await account.refreshTransfers({ skip_sync: false, filter: [] });
  if (assetId === null) {
    return [];
  }
  const response = (await account.listTransfers(assetId)) as unknown;
  const list = Array.isArray(response)
    ? response
    : (response as Record<string, unknown>)?.transfers;
  if (!Array.isArray(list)) {
    return [];
  }
  const mapped: TransferInfo[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const transferId = String(
      record.transfer_id ?? record.transferId ?? record.idx ?? record.txid ?? '',
    );
    if (transferId.length === 0) {
      continue;
    }
    const assignments = Array.isArray(record.assignments) ? record.assignments : [];
    const fungible = assignments.find((item: Record<string, unknown>) => item.type === 'Fungible');
    const amountRaw = record.receive_amount ?? record.amount ?? fungible?.value ?? null;
    mapped.push({
      transferId,
      ...(typeof record.recipient_id === 'string' ? { recipientId: record.recipient_id } : {}),
      kind: String(record.kind ?? ''),
      status: String(record.status ?? ''),
      amount:
        typeof amountRaw === 'number' && Number.isFinite(amountRaw)
          ? amountRaw
          : null,
    });
  }
  return mapped;
}

/** Fallback HTLC minimum (msat) when node info omits rgb_htlc_min_msat; RLN rejects RGB invoices below 1000 msat. */
const DEFAULT_RGB_HTLC_MIN_MSAT = 3_000_000;

const DEFAULT_INVOICE_EXPIRY_SEC = 3600;

/**
 * Creates the receiver's USDm Lightning invoice (the payer pays it over
 * the LSP channel or a direct one). With an asset, RLN requires amt_msat
 * at or above rgb_htlc_min_msat (at least 1000 msat); read it from the
 * node's own info just like remoteRlnGateway. Uses the verified camelCase
 * request shape { amountMsat?, expirySec, assetId?, assetAmount? } of the
 * WDK account.
 */
export async function createUsdmLightningInvoice(
  account: MetevoWallet['account'],
  usdmAssetId: string | null,
  amountBaseUnits: number | null,
  expirySec: number = DEFAULT_INVOICE_EXPIRY_SEC,
): Promise<{ invoice: string; paymentHash: string | null }> {
  if (usdmAssetId === null) {
    throw new Error('the USDm asset is not known to this wallet');
  }
  const info =
    typeof account.getNodeInfo === 'function'
      ? ((await account.getNodeInfo()) as Record<string, unknown> | null | undefined)
      : undefined;
  const rawMin = Number(info?.rgb_htlc_min_msat ?? info?.rgbHtlcMinMsat);
  const amountMsat =
    Number.isFinite(rawMin) && rawMin >= 1000 ? rawMin : DEFAULT_RGB_HTLC_MIN_MSAT;
  const response = (await account.createLightningInvoice({
    amountMsat,
    expirySec,
    assetId: usdmAssetId,
    ...(amountBaseUnits !== null ? { assetAmount: amountBaseUnits } : {}),
  })) as Record<string, unknown>;
  const invoice = String(response?.invoice ?? '');
  if (invoice.length === 0) {
    throw new Error('createLightningInvoice returned no invoice');
  }
  let paymentHash = String(response?.payment_hash ?? response?.paymentHash ?? '');
  if (paymentHash.length === 0 && typeof account.decodeInvoice === 'function') {
    // Bare RLN's createLightningInvoice returns only { invoice }; decode it so
    // the receiver's payment watcher tracks the LN paymentHash instead of
    // falling back to on-chain RGB transfer polling.
    const decoded = (await account.decodeInvoice(invoice)) as
      | Record<string, unknown>
      | null
      | undefined;
    paymentHash = String(decoded?.payment_hash ?? decoded?.paymentHash ?? '');
  }
  return {
    invoice,
    paymentHash: paymentHash.length > 0 ? paymentHash : null,
  };
}

/**
 * Whether this node has a usable channel with exactly this peer (the
 * direct-route condition for in-person payments over the local link).
 */
export async function hasUsableChannelWith(
  account: MetevoWallet['account'],
  peerPubkey: string,
): Promise<boolean> {
  const channels = (await account.listChannels()) as any;
  const list = Array.isArray(channels) ? channels : channels?.channels ?? [];
  const target = peerPubkey.toLowerCase();
  return list.some(
    (c: any) =>
      String(c?.peer_pubkey ?? '').toLowerCase() === target &&
      (c.is_usable ?? c.ready) === true,
  );
}

export async function findAssetIdByTicker(
  account: MetevoWallet['account'],
  ticker: string = DEFAULT_USDM_TICKER,
): Promise<string | null> {
  try {
    const assets = (await account.listAssets(['Ifa', 'Nia'])) as any;
    const groups = [assets?.ifa ?? [], assets?.nia ?? []];
    for (const group of groups) {
      for (const asset of group) {
        if (String(asset?.ticker ?? '').toLowerCase() === ticker.toLowerCase()) {
          return asset.asset_id;
        }
      }
    }
  } catch {
    /* fall through to channel discovery */
  }
  try {
    const channels = (await account.listChannels()) as any;
    const list = Array.isArray(channels) ? channels : channels?.channels ?? [];
    for (const channel of list) {
      if (typeof channel?.asset_id === 'string' && channel.asset_id.length > 0) {
        return channel.asset_id;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Taker side of an atomic swap: authorize the exact swapstring on the RLN node.
 * `@utexo/wdk-rgb-lightning` intentionally leaves atomic swaps on the native
 * binding (`account._node.taker`) rather than the high-level WDK account facade.
 */
export async function whitelistSwapOnAccount(
  account: MetevoWallet['account'],
  swapstring: string,
): Promise<void> {
  type TakerTarget = { taker?: (request: { swapstring: string }) => unknown };
  const direct = account as unknown as TakerTarget & { _node?: TakerTarget };
  if (typeof direct.taker === 'function') {
    await Promise.resolve(direct.taker({ swapstring }));
    return;
  }
  if (direct._node && typeof direct._node.taker === 'function') {
    await Promise.resolve(direct._node.taker({ swapstring }));
    return;
  }
  throw new PaymentValidationError('this node cannot authorize a swap');
}

export async function shutdownMetevoWallet(wallet: MetevoWallet): Promise<void> {
  try {
    await wallet.account.shutdown();
  } finally {
    wallet.manager.dispose();
  }
}
