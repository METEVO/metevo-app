import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { ASSET, baseUnitsToWhole } from '../config/asset';
import { ENV } from '../config/env';
import { recordSettledPayment } from '../services/metevo/paymentJournal';
import { createKaleidoMakerClient, type KaleidoMarketAsset } from '../services/swap/kaleidoMaker';
import { KaleidoSwapFlow } from '../services/swap/kaleidoSwap';
import { createKaleidoSwapStore } from '../services/swap/kaleidoSwapStore';
import { announceForAccessibility, speakEnglish } from '../utils/speaker';
import { useWalletSession } from './useWalletSession';

function formatSpokenAsset(rawAmount: number): string {
  const whole = baseUnitsToWhole(rawAmount);
  const full = whole.toFixed(ASSET.precision);
  const trimmed = full.replace(/(\.\d{2,}?)0+$/, '$1');
  return `${trimmed} ${ASSET.spokenName}`;
}

export function isKaleidoSwapEnabled(): boolean {
  return (
    typeof ENV.EXPO_PUBLIC_SWAP_MAKER_URL === 'string' &&
    ENV.EXPO_PUBLIC_SWAP_MAKER_URL.length > 0 &&
    ENV.EXPO_PUBLIC_WALLET_MODE !== 'mock'
  );
}

export function useKaleidoSwap() {
  const session = useWalletSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const nodePubkey = session.wallet?.nodePubkey ?? '';
  const enabled = isKaleidoSwapEnabled() && nodePubkey.length > 0;

  const flow = useMemo(() => {
    const client = createKaleidoMakerClient({
      baseUrl: ENV.EXPO_PUBLIC_SWAP_MAKER_URL ?? '',
    });
    let marketAsset: KaleidoMarketAsset | null = null;
    const resolveAsset = async (): Promise<KaleidoMarketAsset> => {
      if (marketAsset !== null) return marketAsset;
      const assets = await client.listAssets();
      if (ASSET.assetId !== null) {
        const pinned = assets.find((asset) => asset.assetId === ASSET.assetId);
        if (pinned === undefined) throw new Error('the maker does not list this asset');
        marketAsset = pinned;
        return pinned;
      }
      const byTicker = assets.find(
        (asset) => asset.ticker.toLowerCase() === ASSET.ticker.toLowerCase(),
      );
      if (byTicker === undefined) throw new Error('the maker does not list this asset');
      marketAsset = byTicker;
      return byTicker;
    };

    return new KaleidoSwapFlow({
      async quote(sats) {
        const asset = await resolveAsset();
        if (asset.precision !== ASSET.precision) {
          throw new Error('the maker asset precision does not match this build');
        }
        return client.quote(asset.assetId, sats);
      },
      init: (quote) => client.init(quote),
      async whitelist(swapstring) {
        const gateway = sessionRef.current;
        if (gateway.whitelistSwap === undefined) {
          throw new Error('this wallet cannot authorize a swap');
        }
        await gateway.whitelistSwap(swapstring);
      },
      execute: (init) => client.execute(init, nodePubkey),
      status: (paymentHash) => client.status(paymentHash),
      async authorize(reason) {
        const { hasDeviceLock, authenticateToAccessSecrets } = await import(
          '../services/metevo/secure-store'
        );
        if (await hasDeviceLock().catch(() => true)) {
          await authenticateToAccessSecrets(reason);
        }
      },
      announce(text) {
        speakEnglish(text);
        announceForAccessibility(text);
      },
      formatAsset: formatSpokenAsset,
      expectedAssetId: () => ASSET.assetId,
      async onCompleted(quote, init) {
        await recordSettledPayment(
          {
            paymentKey: init.paymentHash,
            direction: 'received',
            amountUsdm: baseUnitsToWhole(quote.assetAmount),
            counterparty: `${ASSET.displayLabel} swap`,
            channel: 'remote',
            demo: false,
          },
          new Date(),
          quote.assetId,
        );
        await sessionRef.current.refreshWallet().catch(() => undefined);
      },
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }, createKaleidoSwapStore());
  }, [nodePubkey]);

  const state = useSyncExternalStore(flow.subscribe, flow.getState);
  useEffect(() => {
    void flow.restore();
    return () => flow.dispose();
  }, [flow]);

  return { flow, state, enabled };
}
