/**
 * The METEVO wallet worklet: hosts the native rgb-lightning-node inside a
 * Bare runtime on the mobile device with:
 *   - RLN's deterministic internal KeysManager (no separate VLS redb store,
 *     so clean-phone VSS restore recovers full send/receive signing immediately)
 *   - Crash-consistent SQLite persistence (`rln_db`)
 *   - Fail-closed local state verification before any network/LSP connection
 *   - Encrypted VSS cloud backup with single-writer fencing
 *
 * Protocol (JSON lines over BareKit IPC):
 *   app -> worklet: {"id":1,"method":"openWallet","params":{...}}\n
 *   worklet -> app: {"id":1,"ok":true,"result":{...}}\n
 *                   {"id":1,"ok":false,"error":"...","errorCode":"..."}\n
 *   worklet -> app: {"event":"progress","step":"...","message":"..."}\n
 */
import crypto from 'bare-crypto'
import fs from 'bare-fs'
import WalletManagerRgbLightning, { BareRgbLightningBinding } from '@utexo/wdk-rgb-lightning'
import {
  PaymentValidationError,
  assertInvoiceMatchesReview,
  assertPayableInvoice,
  assertRgbReceiveRequest,
  decodedInvoiceView,
  requireExpectedAssetId,
  createUsdmReceiveInvoice,
  createMetevoWallet,
  createUsdmLightningInvoice,
  findAssetIdByTicker,
  getMetevoWalletStatus,
  getPaymentStatus,
  hasUsableChannelWith,
  refreshWalletTransfers,
  shutdownMetevoWallet,
  whitelistSwapOnAccount,
} from './compiled/services/metevo/wallet.js'
import { createSessionGuard } from './compiled/services/metevo/sessionGuard.js'

const { IPC } = BareKit

// Derive a deterministic, high-entropy RLN encryption password strictly in
// memory from the BIP-39 mnemonic (never persisted in plaintext on disk).
const sessionGuard = createSessionGuard()

function deriveNodePassword(mnemonic) {
  return crypto
    .createHash('sha256')
    .update(`metevo-rln-internal-v1:${String(mnemonic).trim()}`)
    .digest('hex')
}

// Use RLN's built-in deterministic KeysManager (SdkNode.init + SdkNode.unlock)
// rather than an external VLS redb store. This guarantees that a clean phone
// restoring LDK + RGB state from encrypted VSS can immediately derive every
// channel commitment secret from the 24-word seed and continue signing
// payments without losing channel state.
BareRgbLightningBinding.prototype.attachExternalSigner = function noopAttachExternalSigner() {
  // No external VLS signer needed in deterministic KeysManager mode.
}

BareRgbLightningBinding.prototype.unlock = function unlockInternalKeysManager(unlockRequest) {
  sessionGuard.assertCanBind(this)
  const { mnemonic, password } = sessionGuard.requireSecrets()
  const node = this.ensureNode()
  if (!this._sdkInitDone) {
    try {
      node.init(password, mnemonic)
      console.log('[worklet] SdkNode.init succeeded (deterministic KeysManager)')
    } catch (e) {
      const msg = String(e && e.message ? e.message : e)
      if (!/Conflict|AlreadyInitialized|already initialized/i.test(msg)) {
        throw e
      }
    }
    this._sdkInitDone = true
  }
  node.unlock({
    ...unlockRequest,
    password,
  })
  sessionGuard.bind(this)
}

// On Android a worklet abort takes the whole app process down with it.
// Never let an unexpected async failure reach the runtime's default abort:
// report it over IPC so the app can log it and surface it to the user.
function reportFatal(scope, cause) {
  const message = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)
  try {
    console.error(`[worklet] ${scope}: ${message}`)
  } catch {
    /* console may be unavailable late in shutdown */
  }
  try {
    IPC.write(JSON.stringify({ event: 'worklet-error', scope, message }) + '\n')
  } catch {
    /* IPC already closed - nothing more we can do */
  }
}

if (typeof process !== 'undefined' && typeof process.on === 'function') {
  process.on('uncaughtException', (cause) => reportFatal('uncaughtException', cause))
  process.on('unhandledRejection', (cause) => reportFatal('unhandledRejection', cause))
}

let wallet = null
let activeDataDir = null
let activeVssEnabled = false
let usdmAssetId = null
let activeAssetTicker = undefined
let lastObservedBalance = null
let openInFlight = null
let backupChain = Promise.resolve()

const CHANNEL_POLL_INTERVAL_MS = 2_000
const DEFAULT_CHANNEL_TIMEOUT_MS = 120_000
const SQLITE_MAGIC = 'SQLite format 3\0'

function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function emitProgress(step, message) {
  IPC.write(JSON.stringify({ event: 'progress', step, message }) + '\n')
}

function requireOpenWallet() {
  if (wallet === null) {
    throw new PaymentValidationError('the wallet is not open')
  }
  return wallet
}

function makeTypedError(code, message) {
  const error = new Error(message)
  error.name = code
  return error
}

function fileExists(filePath) {
  try {
    fs.statSync(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Fail-closed integrity check on existing local node storage BEFORE any
 * network connection or unlock attempt. If persisted state is truncated or
 * unreadable, refuse to proceed so the phone never reconnects to the LSP
 * with missing channel state.
 */
function assertLocalStateReadable(dataDir) {
  if (!fileExists(dataDir)) {
    return
  }

  const keySourcePath = `${dataDir}/key_source.json`
  if (fileExists(keySourcePath)) {
    try {
      const rawKeySource = fs.readFileSync(keySourcePath, 'utf8')
      const parsed = JSON.parse(rawKeySource)
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('key_source.json is not a JSON object')
      }
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      console.error('[worklet] FAIL-CLOSED: corrupted key_source.json:', detail)
      throw makeTypedError(
        'WalletStateCorruptedError',
        `Saved key_source.json is unreadable (${detail})`,
      )
    }
  }

  const rlnDbPath = `${dataDir}/rln_db`
  if (fileExists(rlnDbPath)) {
    try {
      const stat = fs.statSync(rlnDbPath)
      if (stat.size < 100) {
        throw new Error(`rln_db truncated (${stat.size} bytes)`)
      }
      const fd = fs.openSync(rlnDbPath, 'r')
      let header = ''
      try {
        const headerBytes = Buffer.alloc(16)
        const read = fs.readSync(fd, headerBytes, 0, 16, 0)
        header = Buffer.from(headerBytes.subarray(0, read)).toString('latin1')
      } finally {
        fs.closeSync(fd)
      }
      if (header !== SQLITE_MAGIC) {
        throw new Error('rln_db failed SQLite header check')
      }
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'WalletStateCorruptedError') {
        throw cause
      }
      const detail = cause instanceof Error ? cause.message : String(cause)
      console.error('[worklet] FAIL-CLOSED: corrupted rln_db:', detail)
      throw makeTypedError(
        'WalletStateCorruptedError',
        `Saved rln_db is unreadable (${detail})`,
      )
    }
  }
}

function classifyErrorCode(cause) {
  if (cause instanceof Error) {
    if (
      cause.name === 'WalletStateCorruptedError' ||
      cause.name === 'WalletVssFenceError' ||
      cause.name === 'WalletVssUnreachableError'
    ) {
      return cause.name
    }
  }
  const message = cause instanceof Error ? cause.message : String(cause)
  if (
    /owned by another|won the race|vss fence.*conflict|another rgb-lightning-node instance/i.test(
      message,
    )
  ) {
    return 'WalletVssFenceError'
  }
  if (/VSS restore failed|VSS fence (read|acquire) failed|FailedVssInit/i.test(message)) {
    return 'WalletVssUnreachableError'
  }
  if (/FailedPeerConnection/.test(message)) {
    return 'BankUnreachableError'
  }
  if (
    /SQLite|malformed|not a database|corrupt|InvalidValue|ChannelManager|deserialize|decode|ExternalSignerMismatch|CorruptedMnemonic|key_source|InvalidData|UnexpectedEof|database disk image/i.test(
      message,
    )
  ) {
    return 'WalletStateCorruptedError'
  }
  return null
}

function recoverInterruptedRehydrationBackup(dataDir) {
  const rlnDbPath = `${dataDir}/rln_db`
  const bakPath = `${dataDir}/rln_db.crash-bak`
  if (!fileExists(rlnDbPath) && fileExists(bakPath)) {
    try {
      fs.renameSync(bakPath, rlnDbPath)
      console.log('[worklet] restored rln_db from interrupted crash-recovery backup')
    } catch (cause) {
      console.warn('[worklet] could not restore rln_db.crash-bak:', cause)
    }
  }
}

/**
 * Moves aside the local SQLite mirror (`rln_db`) so `unlock()` re-hydrates a
 * single consistent snapshot from authoritative remote-first VSS.
 *
 * Why: RLN's `RemoteFirstKvStore` commits `monitor_updates` and `_/_/manager`
 * to VSS first and mirrors them to local `rln_db` best-effort. After an abrupt
 * crash (`SIGKILL` / `am force-stop`), `rln_db` can lag VSS. Leaving a stale
 * `rln_db` on disk causes RLN to skip `restore_from_vss()` (reading the stale
 * local `_/_/manager`) while `RemoteFirstKvStore` still fetches newer
 * `monitor_updates` from VSS — producing a split-brain `OutdatedChannelManager`
 * force-close even when VSS itself is 100% consistent.
 */
function stageRlnDbForVssRehydration(dataDir) {
  const rlnDbPath = `${dataDir}/rln_db`
  const bakPath = `${dataDir}/rln_db.crash-bak`
  if (fileExists(bakPath)) {
    try {
      fs.unlinkSync(bakPath)
    } catch {
      /* ignore */
    }
  }
  if (fileExists(rlnDbPath)) {
    fs.renameSync(rlnDbPath, bakPath)
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${rlnDbPath}${suffix}`
    if (fileExists(sidecar)) {
      try {
        fs.unlinkSync(sidecar)
      } catch {
        /* ignore */
      }
    }
  }
  return bakPath
}

function cleanupRlnDbBackup(bakPath) {
  if (!bakPath || !fileExists(bakPath)) return
  try {
    fs.unlinkSync(bakPath)
  } catch {
    /* ignore */
  }
}

function rollbackRlnDbBackup(dataDir, bakPath) {
  if (!bakPath || !fileExists(bakPath)) return
  const rlnDbPath = `${dataDir}/rln_db`
  try {
    if (fileExists(rlnDbPath)) {
      fs.unlinkSync(rlnDbPath)
    }
    fs.renameSync(bakPath, rlnDbPath)
  } catch (cause) {
    console.warn('[worklet] could not roll back rln_db.crash-bak:', cause)
  }
}

/**
 * Clears the VSS single-writer fence for this wallet identity on a locked
 * node handle. On a clean phone (no rln_db yet), initializes the encrypted
 * mnemonic inside rln_db first (without unlocking or connecting to any
 * Lightning peer) so RLN's vss_clear_fence derives the exact VSS store_id.
 */
async function performVssClearFence(mnemonic, walletConfig) {
  const password = deriveNodePassword(mnemonic)
  const manager = new WalletManagerRgbLightning(mnemonic, {
    network: walletConfig.network,
    dataDir: walletConfig.dataDir,
    enableVirtualChannelsV0: walletConfig.enableVirtualChannelsV0 ?? true,
    vssUrl: walletConfig.vssUrl,
    ...(walletConfig.vssAllowHttp === true ? { vssAllowHttp: true } : {}),
    vssAllowEmptyRestore: false,
  })
  const account = await manager.getAccount(0)
  try {
    const binding = account._binding
    if (binding) {
      const node = binding.ensureNode()
      if (node && typeof node.init === 'function') {
        try {
          node.init(password, mnemonic)
        } catch (initErr) {
          const msg = initErr instanceof Error ? initErr.message : String(initErr)
          if (!/Conflict|AlreadyInitialized|already initialized/i.test(msg)) {
            throw initErr
          }
        }
      }
    }
    await account.clearVssFence(password)
    console.log('[worklet] vssClearFence succeeded')
  } finally {
    try {
      await account.shutdown()
    } catch {
      /* ignore */
    }
    try {
      manager.dispose()
    } catch {
      /* ignore */
    }
  }
}

async function isPeerConnected(account, peerPubkey) {
  try {
    const peers = await account.listPeers()
    const list = Array.isArray(peers) ? peers : peers?.peers ?? []
    const target = peerPubkey.toLowerCase()
    return list.some((p) => String(p?.pubkey ?? '').toLowerCase() === target)
  } catch {
    return false
  }
}

/**
 * Connects to the LSP peer idempotently. RLN auto-reconnects persisted channel
 * peers right after unlock, so an explicit connectPeer() can race with that
 * connection and raise FailedPeerConnection while the primary connection
 * completes milliseconds later.
 */
async function connectLspPeerIdempotent(account, peerUri) {
  const peerPubkey = String(peerUri).split('@')[0]
  if (peerPubkey && (await isPeerConnected(account, peerPubkey))) {
    return
  }
  if (typeof account.connectPeer !== 'function') {
    return
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    console.log('[worklet] connecting peer, attempt ' + attempt)
    try {
      await account.connectPeer(peerUri)
      console.log('[worklet] peer connected')
      return
    } catch (cause) {
      for (let wait = 0; wait < 4; wait += 1) {
        await waitFor(250)
        if (peerPubkey && (await isPeerConnected(account, peerPubkey))) {
          console.log('[worklet] peer already connected after auto-reconnect race')
          return
        }
      }
      if (attempt === 3) {
        throw cause
      }
    }
  }
}

function triggerVssBackup(reason) {
  if (!activeVssEnabled || wallet === null) {
    return Promise.resolve({ skipped: true })
  }
  const run = async () => {
    if (wallet === null || !activeVssEnabled) {
      return { skipped: true }
    }
    try {
      const result = await wallet.account.vssBackup()
      console.log(
        '[worklet] vssBackup ok reason=' + reason + ' version=' + String(result?.version ?? 'n/a'),
      )
      return result
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      console.warn('[worklet] vssBackup failed reason=' + reason + ':', detail)
      return { error: detail }
    }
  }
  backupChain = backupChain.then(run, run)
  return backupChain
}

async function openWalletImpl({
  mnemonic,
  walletConfig,
  lspPeerUri,
  channelTimeoutMs,
  pinnedAssetId,
  assetTicker,
  takeOver,
}) {
  emitProgress('opening-node', 'Opening…')
  console.log(
    '[worklet] openWallet dataDir:',
    walletConfig.dataDir,
    'indexer:',
    walletConfig.indexerUrl,
    'vss:',
    walletConfig.vssUrl ?? '(disabled)',
  )

  const resolvedPinnedAssetId =
    typeof pinnedAssetId === 'string' && pinnedAssetId.trim().length > 0
      ? pinnedAssetId.trim()
      : null
  const resolvedAssetTicker =
    typeof assetTicker === 'string' && assetTicker.trim().length > 0
      ? assetTicker.trim()
      : undefined

  if (wallet !== null && activeDataDir === walletConfig.dataDir) {
    if (resolvedPinnedAssetId) {
      usdmAssetId = resolvedPinnedAssetId
    }
    if (resolvedAssetTicker) {
      activeAssetTicker = resolvedAssetTicker
    }
    if (lspPeerUri) {
      await connectLspPeerIdempotent(wallet.account, lspPeerUri)
    }
    const status = await getMetevoWalletStatus(wallet.account, usdmAssetId)
    emitProgress('ready', 'Wallet connected')
    return { channelReady: status.usdmChannelReady }
  }

  if (wallet !== null) {
    throw new Error('another wallet is already open: shut it down first')
  }

  // Restore any backup left behind if the previous crash interrupted
  // VSS rehydration, then run our fail-closed local integrity check BEFORE
  // opening or touching the network.
  recoverInterruptedRehydrationBackup(walletConfig.dataDir)
  assertLocalStateReadable(walletConfig.dataDir)

  sessionGuard.stageSecrets(mnemonic, deriveNodePassword(mnemonic))
  activeDataDir = walletConfig.dataDir
  activeVssEnabled = Boolean(walletConfig.vssUrl)

  try {
    await unlockWalletNode(mnemonic, walletConfig, takeOver === true)
    sessionGuard.clearSecrets()
    return await connectAndProvision({
      walletConfig,
      lspPeerUri,
      channelTimeoutMs,
      pinnedAssetId: resolvedPinnedAssetId,
      assetTicker: resolvedAssetTicker,
    })
  } catch (cause) {
    await discardFailedOpen()
    throw cause
  } finally {
    sessionGuard.clearSecrets()
  }
}

async function discardFailedOpen() {
  const failedWallet = wallet
  wallet = null
  activeDataDir = null
  activeVssEnabled = false
  usdmAssetId = null
  activeAssetTicker = undefined
  sessionGuard.releaseNode()
  if (failedWallet === null) {
    return
  }
  try {
    await shutdownMetevoWallet(failedWallet)
  } catch (cause) {
    console.warn('[worklet] shutdown after failed open did not complete:', cause)
  }
}

async function unlockWalletNode(mnemonic, walletConfig, takeOver) {
  if (takeOver && walletConfig.vssUrl) {
    await takeOverFromVss(mnemonic, walletConfig)
    return
  }
  try {
    wallet = await createMetevoWallet(mnemonic, walletConfig)
  } catch (cause) {
    console.error(
      '[worklet] FAIL-CLOSED unlock aborted; refusing to connect to LSP:',
      classifyErrorCode(cause) ?? 'Error',
      cause instanceof Error ? cause.message : String(cause),
    )
    throw cause
  }
}

/**
 * The owner asked to use the wallet on this phone. A local crash marker cannot
 * prove that the fence still belongs to this phone (the wallet may have been
 * restored elsewhere since), so taking over is never automatic. Local `rln_db`
 * may lag VSS, so it is re-hydrated from remote-first VSS as one snapshot.
 */
async function takeOverFromVss(mnemonic, walletConfig) {
  console.log('[worklet] owner-confirmed takeover: clearing VSS fence')
  await performVssClearFence(mnemonic, walletConfig)
  const bakPath = stageRlnDbForVssRehydration(walletConfig.dataDir)
  try {
    wallet = await createMetevoWallet(mnemonic, walletConfig)
    cleanupRlnDbBackup(bakPath)
  } catch (cause) {
    rollbackRlnDbBackup(walletConfig.dataDir, bakPath)
    throw cause
  }
}

async function connectAndProvision({
  walletConfig,
  lspPeerUri,
  channelTimeoutMs,
  pinnedAssetId,
  assetTicker,
}) {
  await wallet.account.getNodeInfo()
  activeAssetTicker =
    typeof assetTicker === 'string' && assetTicker.trim().length > 0
      ? assetTicker.trim()
      : undefined
  if (typeof pinnedAssetId === 'string' && pinnedAssetId.trim().length > 0) {
    usdmAssetId = pinnedAssetId.trim()
  } else {
    usdmAssetId = await findAssetIdByTicker(wallet.account, activeAssetTicker)
  }

  emitProgress('connecting-lsp', 'Connecting to the METEVO LSP…')
  if (lspPeerUri) {
    await connectLspPeerIdempotent(wallet.account, lspPeerUri)
  }
  await waitFor(CHANNEL_POLL_INTERVAL_MS)

  emitProgress('provisioning-channel', 'Opening your USDm channel…')
  const deadline = Date.now() + (channelTimeoutMs ?? DEFAULT_CHANNEL_TIMEOUT_MS)
  let status = await getMetevoWalletStatus(wallet.account, usdmAssetId)
  while (!status.usdmChannelReady && Date.now() < deadline) {
    await waitFor(CHANNEL_POLL_INTERVAL_MS)
    if (!usdmAssetId) {
      usdmAssetId = await findAssetIdByTicker(wallet.account, activeAssetTicker)
    }
    status = await getMetevoWalletStatus(wallet.account, usdmAssetId)
  }
  lastObservedBalance = status.usdmBaseUnits

  if (activeVssEnabled) {
    await triggerVssBackup('open-wallet')
  }

  emitProgress('ready', 'Wallet connected')
  return { channelReady: status.usdmChannelReady }
}

async function openWallet(params) {
  if (openInFlight !== null) {
    return openInFlight
  }
  openInFlight = openWalletImpl(params).finally(() => {
    openInFlight = null
  })
  return openInFlight
}

async function takeOverWallet(params) {
  return openWallet({ ...params, takeOver: true })
}

async function readStatus() {
  if (wallet === null) {
    return {
      nodePubkey: null,
      btcSpendableSat: 0,
      balanceUsdmBaseUnits: null,
      channelReady: false,
    }
  }
  if (!usdmAssetId) {
    usdmAssetId = await findAssetIdByTicker(wallet.account, activeAssetTicker)
  }
  const status = await getMetevoWalletStatus(wallet.account, usdmAssetId)
  if (
    activeVssEnabled &&
    status.usdmBaseUnits !== null &&
    status.usdmBaseUnits !== lastObservedBalance
  ) {
    lastObservedBalance = status.usdmBaseUnits
    void triggerVssBackup('balance-changed')
  }
  return {
    usdmAssetId,
    nodePubkey: status.pubkey,
    btcSpendableSat: status.btcSpendableSat,
    balanceUsdmBaseUnits: status.usdmBaseUnits,
    channelReady: status.usdmChannelReady,
    channelUnreachable: status.usdmChannelOpen && !status.usdmChannelReady,
  }
}

async function submitPayment({ invoice, expected }) {
  // Real-node boundary: a non-bolt11 proposal fails before sendPayment.
  assertPayableInvoice(invoice)
  const { account } = requireOpenWallet()
  if (expected) {
    usdmAssetId = usdmAssetId || (await findAssetIdByTicker(account, activeAssetTicker))
    assertInvoiceMatchesReview(
      decodedInvoiceView(await account.decodeInvoice(invoice)),
      expected,
      requireExpectedAssetId(usdmAssetId),
    )
  }
  const response = await account.sendPayment({ invoice })
  const paymentHash = String(response?.payment_hash ?? response?.paymentHash ?? '')
  if (activeVssEnabled) {
    void triggerVssBackup('send-payment')
  }
  return { paymentHash: paymentHash.length > 0 ? paymentHash : null }
}

async function decodeInvoice({ invoice }) {
  return decodedInvoiceView(await requireOpenWallet().account.decodeInvoice(invoice))
}

async function createRgbReceiveInvoice({ assetId, amountBaseUnits }) {
  assertRgbReceiveRequest(assetId, amountBaseUnits)
  if (usdmAssetId === null) throw new PaymentValidationError('the USDm asset is not known to this wallet')
  if (usdmAssetId !== assetId) throw new PaymentValidationError('unexpected receive asset')
  const result = await createUsdmReceiveInvoice(requireOpenWallet().account, { assetId, amountBaseUnits })
  if (!result.recipientId) throw new PaymentValidationError('RGB receive invoice has no recipient id')
  return { invoice: result.invoice, recipientId: result.recipientId }
}

async function checkPayment({ paymentHash }) {
  return getPaymentStatus(requireOpenWallet().account, paymentHash)
}

async function refreshTransfers() {
  // The node needs periodic refreshTransfers calls to settle pending RGB
  // transfers; the settlement watcher in the app polls this handler.
  return refreshWalletTransfers(requireOpenWallet().account, usdmAssetId)
}

async function createUsdmInvoice({ amountBaseUnits, expirySec }) {
  const { account } = requireOpenWallet()
  if (!usdmAssetId) {
    usdmAssetId = await findAssetIdByTicker(account, activeAssetTicker)
  }
  return createUsdmLightningInvoice(
    account,
    usdmAssetId,
    amountBaseUnits ?? null,
    expirySec,
  )
}

async function checkUsableChannelWith({ peerPubkey }) {
  return hasUsableChannelWith(requireOpenWallet().account, peerPubkey)
}

async function connectPeer({ peerUri }) {
  await connectLspPeerIdempotent(requireOpenWallet().account, peerUri)
}

async function whitelistSwap({ swapstring }) {
  await whitelistSwapOnAccount(requireOpenWallet().account, swapstring)
}

async function vssBackup({ reason } = {}) {
  return triggerVssBackup(reason ?? 'explicit')
}

async function vssStatus() {
  if (wallet === null) {
    return { configured: false, url: null, allowHttp: false, lastBackupVersion: null }
  }
  return wallet.account.vssStatus()
}

async function vssClearFence({ mnemonic, walletConfig }) {
  if (wallet !== null) {
    await shutdown()
  }
  await performVssClearFence(mnemonic, walletConfig)
  return { ok: true }
}

async function shutdown() {
  sessionGuard.clearSecrets()
  if (wallet !== null) {
    if (activeVssEnabled) {
      await triggerVssBackup('shutdown')
    }
    try {
      await shutdownMetevoWallet(wallet)
    } finally {
      wallet = null
      activeDataDir = null
      activeVssEnabled = false
      usdmAssetId = null
      activeAssetTicker = undefined
      sessionGuard.releaseNode()
    }
  } else {
    usdmAssetId = null
    activeAssetTicker = undefined
  }
}

const handlers = {
  openWallet,
  takeOverWallet,
  readStatus,
  submitPayment,
  checkPayment,
  decodeInvoice,
  createRgbReceiveInvoice,
  refreshTransfers,
  createUsdmInvoice,
  hasUsableChannelWith: checkUsableChannelWith,
  connectPeer,
  whitelistSwap,
  vssBackup,
  vssStatus,
  vssClearFence,
  shutdown,
}

let receiveBuffer = ''

const PRE_SUBMIT_ERROR_NAMES = new Set([
  'InsufficientFunds',
  'InsufficientBalance',
  'InvalidInvoice',
  'NotUnlocked',
])

function classifyWorkletErrorName(cause) {
  if (cause instanceof PaymentValidationError) {
    return 'PaymentValidationError'
  }
  const explicit = cause && typeof cause === 'object' ? (cause.errorName || cause.name) : null
  if (typeof explicit === 'string' && PRE_SUBMIT_ERROR_NAMES.has(explicit)) {
    return explicit
  }
  const message = cause instanceof Error ? cause.message : String(cause)
  if (/insufficient\s*(funds|balance)/i.test(message)) {
    return 'InsufficientFunds'
  }
  return 'Error'
}

async function dispatchFrame(line) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return
  }
  const handler = handlers[request.method]
  try {
    if (typeof handler !== 'function') {
      throw new Error(`unknown wallet method: ${String(request.method)}`)
    }
    const result = await handler(request.params ?? {})
    IPC.write(JSON.stringify({ id: request.id, ok: true, result }) + '\n')
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause)
    const errorCode = classifyErrorCode(cause)
    IPC.write(
      JSON.stringify({
        id: request.id,
        ok: false,
        error,
        errorName: classifyWorkletErrorName(cause),
        ...(errorCode ? { errorCode } : {}),
      }) + '\n',
    )
  }
}

IPC.on('data', (chunk) => {
  receiveBuffer += Buffer.from(chunk).toString('utf8')
  let newlineIndex = receiveBuffer.indexOf('\n')
  while (newlineIndex !== -1) {
    const line = receiveBuffer.slice(0, newlineIndex)
    receiveBuffer = receiveBuffer.slice(newlineIndex + 1)
    if (line.length > 0) {
      void dispatchFrame(line)
    }
    newlineIndex = receiveBuffer.indexOf('\n')
  }
})
