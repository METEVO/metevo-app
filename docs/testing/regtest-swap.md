# Regtest maker swap

The app talks to the same KaleidoSwap-style maker API in regtest and on signet.
Only `EXPO_PUBLIC_SWAP_MAKER_URL` changes.

## 1. Regtest nodes

Start the existing regtest stack and bootstrap it. Keep two RGB Lightning nodes
with:

- a BTC channel the taker can spend from;
- an RGB asset channel the maker can spend from;
- the asset id and precision used by the app.

The maker node holds the asset. The taker node is the app wallet.

## 2. Local maker

Run the adapter against the maker node:

```bash
MAKER_NODE_URL=http://127.0.0.1:3111 \
MAKER_NODE_TOKEN= \                 # only when the node uses biscuit auth
MAKER_ASSET_ID=rgb:... \
MAKER_ASSET_TICKER=USDM \
MAKER_ASSET_PRECISION=8 \
MAKER_ASSET_PER_SAT=100000 \        # raw units the maker sends per sat
MAKER_HTLC_MIN_MSAT=3000000 \        # node minimum added to the taker debit
MAKER_API_PORT=9090 \
npm run maker:regtest
```

It exposes:

- `GET /api/v1/market/assets`
- `GET /api/v1/market/pairs`
- `POST /api/v1/market/quote`
- `POST /api/v1/swaps/init`
- `POST /api/v1/swaps/execute`
- `POST /api/v1/swaps/atomic/status`

`init` calls the maker node `/makerinit`; `execute` calls `/makerexecute`.
The taker's own node whitelists the swapstring through `/taker`.

## 3. App

```bash
EXPO_PUBLIC_SWAP_MAKER_URL=http://10.0.2.2:9090   # emulator -> host
EXPO_PUBLIC_ASSET_TICKER=USDM
EXPO_PUBLIC_ASSET_ID=rgb:...
EXPO_PUBLIC_ASSET_PRECISION=8
```

The Swap card is the maker card when this URL is set. It shows:

- sats to pay;
- asset amount to receive;
- rate, fee and expiry;
- confirm, pending and result states.

Quotes are consumed once. An ambiguous execute is left pending and never
retried automatically.

## 4. Checks

- BTC → asset completes on regtest; taker asset balance increases.
- Asset → BTC completes in the other direction.
- Expired quote, wrong swapstring, refused whitelist, double tap and app kill
  during execution do not send twice.
- The same client works against the public signet maker once it has liquidity;
  only the URL changes.

## Current limit

The public signet maker has no USDT inventory and its atomic status endpoint is
unhealthy, so the live signet run is blocked. Use regtest until the public
maker is healthy.
