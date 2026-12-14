import { AppState } from 'react-native';

import { PaymentValidationError, describeInvoiceMismatch, requireExpectedAssetId } from './paymentGuard';
import { ASSET } from '../../config/asset';
import { ENV } from '../../config/env';
import { regtestDevHooksEnabled } from '../../config/regtestDev';
import {
  loadDeviceWalletConfig,
  walletConfigFromDevice,
} from './deviceConfig';
import {
  createWalletEntry,
  listWallets,
  readWalletMnemonicById,
  requireOwnerPresence,
  walletExistsOnDevice,
} from './secure-store';
import type { StoredWalletMeta } from './wallet-gateway';
import type { MetevoPaymentStatus } from './paymentGuard';
import type {
  WalletProgressListener,
  WalletSessionGateway,
  WalletSessionSnapshot,
  WalletSetupStep,
} from './wallet-gateway';

// bare-module types the worklet source by the URL extension of its name:
// only a ".bundle" suffix is recognized as a bare bundle and mounted as
// one. Any other extension is compiled as a plain script, which dies on
// the bundle header's first ':' and SIGABRTs the whole app (observed on
// react-native-bare-kit 0.15.5, bare-module 7.0.3).
const WORKLET_ENTRY_NAME = '/wallet.bundle';

type WorkletInstance = {
  IPC: {
    on(event: string, handler: (chunk: Uint8Array) => void): void;
    write(chunk: Uint8Array): void;
  };
  start(entry: string, source: string): void;
  terminate?: () => void;
};
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (cause: Error) => void;
};

/**
 * The device gateway: runs the real native rgb-lightning-node inside a Bare
 * worklet and talks to it over IPC with the same WalletSessionGateway contract
 * the UI already knows. The app side owns SecureStore, biometrics and the
 * provisioned device config; the seed crosses the in-process IPC bridge once
 * per open.
 */
export function createBareWalletSessionGateway(): WalletSessionGateway {
  let worklet: WorkletInstance | null = null;
  const pending = new Map<number, PendingRequest>();
  let nextRequestId = 1;
  let progressListener: WalletProgressListener | null = null;
  let receiveBuffer = '';
  let openInFlight: Promise<void> | null = null;
  let appStateSub: { remove?: () => void } | null = null;

  async function ensureWorkletStarted(): Promise<WorkletInstance> {
    if (worklet !== null) {
      return worklet;
    }
    // Load the pre-packed JS module directly (same pattern as QVAC's
    // worker.mobile.bundle.js). Unlike fetch(Image.resolveAssetSource(...)),
    // require() works identically in debug and Android release APKs, and
    // preserves `linked:libXXX.so` addon specifiers for bare-module@7.0.3.
    const bundleContent = require('../../../bare/wallet.bundle.js') as string;

    // Lazy require: bare-kit's JS calls TurboModuleRegistry.getEnforcing at
    // import time, which must never happen in runtimes without the native
    // BareKit module (Expo Go, mock mode, Node tooling).
    const { Worklet } = require('react-native-bare-kit') as typeof import('react-native-bare-kit');
    const started = new Worklet();
    started.IPC.on('data', (chunk: Uint8Array) => {
      receiveBuffer += new TextDecoder().decode(chunk);
      let newlineIndex = receiveBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = receiveBuffer.slice(0, newlineIndex);
        receiveBuffer = receiveBuffer.slice(newlineIndex + 1);
        if (line.length > 0) {
          handleWorkletLine(line);
        }
        newlineIndex = receiveBuffer.indexOf('\n');
      }
    });
    started.start(WORKLET_ENTRY_NAME, bundleContent);
    worklet = started;

    // Trigger an encrypted VSS checkpoint whenever Android backgrounds the app.
    if (
      appStateSub === null &&
      typeof AppState !== 'undefined' &&
      typeof AppState.addEventListener === 'function'
    ) {
      appStateSub = AppState.addEventListener('change', (nextState) => {
        if ((nextState === 'background' || nextState === 'inactive') && worklet !== null) {
          void request('vssBackup', { reason: `app-${nextState}` }).catch(() => undefined);
        }
      });
    }

    return started;
  }

  function handleWorkletLine(line: string) {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (frame.event === 'progress') {
      const event = frame as unknown as { step: string; message: string };
      progressListener?.(event.step as WalletSetupStep, event.message);
      return;
    }
    if (frame.event === 'worklet-error') {
      const event = frame as unknown as { scope: string; message: string };
      console.log('[metevo] worklet fatal:', event.scope, '-', event.message);
      // Fail every in-flight request so the UI surfaces the error instead
      // of waiting on a worklet that is about to die.
      const inFlight = [...pending.values()];
      pending.clear();
      for (const req of inFlight) {
        req.reject(new Error(`wallet node error: ${event.message}`));
      }
      return;
    }
    const pendingRequest = pending.get(Number(frame.id));
    if (pendingRequest === undefined) {
      return;
    }
    pending.delete(Number(frame.id));
    if (frame.ok === true) {
      pendingRequest.resolve(frame.result);
    } else if (frame.errorName === 'PaymentValidationError') {
      pendingRequest.reject(new PaymentValidationError(String(frame.error ?? 'worklet error')));
    } else {
      const error = new Error(String(frame.error ?? 'worklet error'));
      // The worklet sends errorName: 'Error' as a fallback alongside classified
      // errorCode values (WalletVssFenceError, WalletVssUnreachableError,
      // WalletStateCorruptedError); preserve errorCode whenever errorName is generic.
      const errorName =
        typeof frame.errorName === 'string' &&
        frame.errorName.length > 0 &&
        frame.errorName !== 'Error'
          ? frame.errorName
          : frame.errorCode;
      if (typeof errorName === 'string' && errorName.length > 0) {
        error.name = errorName;
      }
      pendingRequest.reject(error);
    }
  }

  async function request(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    const started = await ensureWorkletStarted();
    const requestId = nextRequestId;
    nextRequestId += 1;
    const reply = new Promise<unknown>((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
    });
    started.IPC.write(
      new TextEncoder().encode(
        JSON.stringify({ id: requestId, method, params: params ?? {} }) + '\n',
      ),
    );
    return reply;
  }

  function openThroughWorklet(
    walletId: string,
    onProgress: WalletProgressListener,
    method: 'openWallet' | 'takeOverWallet',
  ): Promise<void> {
    if (openInFlight !== null) {
      return openInFlight;
    }
    openInFlight = (async () => {
      progressListener = onProgress;
      try {
        const device = await loadDeviceWalletConfig();
        await requireOwnerPresence('Open your METEVO wallet');
        const mnemonic = await readWalletMnemonicById(walletId);
        if (mnemonic === null) {
          throw new Error('no wallet seed is stored on this device');
        }
        console.log(
          '[metevo] openWallet: seed loaded,',
          mnemonic.trim().split(/\s+/).length,
          'words',
        );
        const effectiveMnemonic =
          regtestDevHooksEnabled() && device.regtestMnemonic
            ? device.regtestMnemonic
            : mnemonic;
        if (
          regtestDevHooksEnabled() &&
          device.regtestClearFenceOnce === true &&
          device.vssUrl
        ) {
          await request('vssClearFence', {
            mnemonic: effectiveMnemonic,
            walletConfig: walletConfigFromDevice(device),
          });
        }
        await request(method, {
          mnemonic: effectiveMnemonic,
          walletConfig: walletConfigFromDevice(device),
          lspPeerUri: device.lspPeerUri ?? null,
          channelTimeoutMs: ENV.EXPO_PUBLIC_CHANNEL_PROVISION_TIMEOUT_MS,
          pinnedAssetId: ASSET.assetId,
          assetTicker: ASSET.ticker,
        });
        console.log('[metevo] openWallet: worklet reported success');
      } catch (cause) {
        console.log(
          '[metevo] openWallet failed:',
          cause instanceof Error ? cause.name : 'Error',
          cause instanceof Error ? cause.message : String(cause),
        );
        throw cause;
      } finally {
        progressListener = null;
        openInFlight = null;
      }
    })();
    return openInFlight;
  }

  return {
    async listWallets(): Promise<StoredWalletMeta[]> {
      return listWallets();
    },
    async hasStoredWallet() {
      return walletExistsOnDevice();
    },
    async createWallet(name) {
      // Lazy require: the ESM-only BIP-39 source must never load at module
      // import time (mock mode, Expo Go and the unit tests skip it).
      const mnemonicSource = require('./mnemonic') as typeof import('./mnemonic');
      return createWalletEntry(name, () =>
        mnemonicSource.generateMnemonicWithDeviceEntropy(),
      );
    },
    openWallet(walletId: string, onProgress) {
      return openThroughWorklet(walletId, onProgress, 'openWallet');
    },
    takeOverWallet(walletId: string, onProgress) {
      return openThroughWorklet(walletId, onProgress, 'takeOverWallet');
    },
    async readStatus(): Promise<WalletSessionSnapshot> {
      return (await request('readStatus')) as WalletSessionSnapshot;
    },
    async submitPayment(proposal) {
      // The invoice may come from the relay: refuse anything that is not the
      // payment the user reviewed, exactly like the remote gateway.
      if (proposal.expected !== undefined) {
        const [decoded, status] = await Promise.all([
          request('decodeInvoice', { invoice: proposal.invoice }) as Promise<
            import('./paymentGuard').DecodedInvoiceView
          >,
          request('readStatus') as Promise<WalletSessionSnapshot>,
        ]);
        const mismatch = describeInvoiceMismatch(
          decoded,
          proposal.expected,
          requireExpectedAssetId(status.usdmAssetId ?? null),
        );
        if (mismatch !== null) {
          throw new PaymentValidationError(
            `the invoice ${mismatch} does not match the reviewed payment; nothing was submitted`,
          );
        }
      }
      return (await request('submitPayment', {
        invoice: proposal.invoice,
        expected: proposal.expected,
      })) as { paymentHash: string | null };
    },
    async decodeInvoice(invoice) {
      return await request('decodeInvoice', { invoice }) as import('./paymentGuard').DecodedInvoiceView;
    },
    async createRgbReceiveInvoice(assetId, amountBaseUnits) {
      return await request('createRgbReceiveInvoice', { assetId, amountBaseUnits }) as { invoice: string; recipientId: string };
    },
    async checkPayment(paymentHash): Promise<MetevoPaymentStatus> {
      return (await request('checkPayment', { paymentHash })) as MetevoPaymentStatus;
    },
    async refreshTransfers() {
      return (await request('refreshTransfers')) as import('./transferWatcher').TransferInfo[];
    },
    async createUsdmInvoice(amountBaseUnits, expirySec) {
      return (await request('createUsdmInvoice', { amountBaseUnits, expirySec })) as {
        invoice: string;
        paymentHash: string | null;
      };
    },
    async hasUsableChannelWith(peerPubkey) {
      return (await request('hasUsableChannelWith', { peerPubkey })) as boolean;
    },
    async connectPeer(peerUri) {
      await request('connectPeer', { peerUri });
    },
    async whitelistSwap(swapstring) {
      await request('whitelistSwap', { swapstring });
    },
    async shutdown() {
      if (appStateSub !== null) {
        appStateSub.remove?.();
        appStateSub = null;
      }
      if (worklet !== null) {
        const instance = worklet;
        try {
          await request('shutdown');
        } finally {
          // The node is closed; stop the Bare runtime too, so no worker
          // thread or socket survives a wallet shutdown.
          worklet = null;
          instance.terminate?.();
        }
      }
    },
  };
}
