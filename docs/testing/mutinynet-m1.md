# M1 on Mutinynet: USDT invoice between two phones

Milestone M1 runs the METEVO app in `remote` mode against two
`rgb-lightning-node` daemons on Mutinynet (KaleidoSwap's custom signet).
Phone A creates a USDT invoice, phone B pays it over Lightning, and both
phones still show the right balance and history after a restart. Swaps are
not part of M1.

The target asset is KaleidoSwap's signet USDT. The app shows it as `USDT (test)`
and the voice says `USDT`. It is not Tether USD₮. While no USDT can be obtained
(see "Test asset when maker USDT is unavailable"), the same run works with our
own test asset USDm.

## What was checked on 2026-12-13

- The UTEXO binary built from `rln-5f13bfb` accepts `--network signetcustom`.
  A fresh node in a temp directory started with it, `/init` and `/unlock`
  (bodies below) returned 200, `GET /networkinfo` returned
  `{"network":"SignetCustom","height":3670312}`, and `/address` returned a
  `tb1p…` address. An invalid value is rejected by the argument parser
  (`invalid value 'bogusnet' for '--network <NETWORK>'`, exit 2).
- In source: `src/args.rs` types `--network` as `rgb_lib::BitcoinNetwork`.
  `rgb-lib` is pinned to `UTEXO-Protocol/rgb-lib` tag `v0.3.0-beta.32`
  (commit `9ce4e5f`); its `src/utils.rs` parses `"signetcustom"` into
  `BitcoinNetwork::SignetCustom` and maps it to `bitcoin::Network::Signet`.
  In `src/ldk.rs` the unlock refuses `signetcustom` without an `indexer_url`
  (`with custom signet indexer must be provided`), so the indexer is required.
- `GET https://api.signet.kaleidoswap.com/api/v1/market/assets` answers with
  `"network":"signetcustom"` and three assets: BTC (precision 11), USDT
  `rgb:lX~ToKsO-Iup7dJ5-UM794sA-9WD21ge-VHYzBGb-E9PA_h0` ("Tether USD",
  precision 6, layers `RGB_L1`, `RGB_LN`) and XAUT
  `rgb:qrilKFY5-VBmdIOF-cH5ziA8-9K9MIFS-OwsjmXe-yOv3Oa8` (precision 9).
  Always read the id again from the maker; never copy it into code.
- `GET /api/v1/market/pairs` lists BTC/USDT with the USDT side on `RGB_L1`
  and `RGB_LN`, min 500000 and max 1000000000 raw units (0.5 to 1000 USDT).
- `GET /api/v1/swaps/nodeinfo` and `GET /api/v1/lsps1/get_info` did not
  answer: three attempts timed out after 20, 45 and 60 seconds
  (`get_info/` with a trailing slash gives a 307 to the same hanging path).
  The maker's Lightning pubkey, peer address and LSPS1 options are therefore
  still unknown. Until those endpoints answer, the maker cannot be used as a
  channel counterparty.
- No USDT faucet was found. `https://faucet.mutinynet.com` now needs a GitHub
  login and its API answers `Missing token`, so sats must be requested in a
  browser.
- `https://maker.signet.kaleidoswap.com/v2/nodes` lists one LDK node,
  `03999c0815494050cabec922e9357567e16f6a43ce702ac07b87a82f1539cb9fbf@34.76.57.254:9735`.
  It shows BTC only and is not verified as the RGB maker.
- `https://esplora.signet.kaleidoswap.com/blocks/tip/height` and the RGB
  proxy `https://proxy.iriswallet.com/0.2/json-rpc` (`server.info`,
  protocol 0.2) both answered.

`node scripts/mutinynet-check.cjs` repeats these checks (see step 5).

## 1. Host setup

You need the binary from `../rln-5f13bfb/target/release/rgb-lightning-node`,
`curl`, `jq`, `adb` and Node 18 or newer. Each phone gets its own node:

| Node | Phone | REST port | LN peer port | Data dir |
| --- | --- | --- | --- | --- |
| A | phone A, receiver | 3001 | 9735 | `~/metevo-mutinynet/node-a` |
| B | phone B, payer | 3002 | 9736 | `~/metevo-mutinynet/node-b` |

The node refuses to start when a port is taken. Check first:

```bash
ss -ltnp | grep -E ':(3001|3002|9735|9736)\b'
```

If something already listens there (on 2026-12-13 a KaleidoSwap docker node held
3001, 3002 and 9735, and a wasm-sdk esplora container was in the way; both
were stopped), pick other host ports, for example 3201/9835 and 3202/9836, and use
them everywhere below. The phones always talk to `localhost:3001`;
`adb reverse` maps that to whichever host port belongs to their node.

Use new, empty data directories. Never point a Mutinynet node at a regtest or
testnet data directory.

```bash
RLN=../rln-5f13bfb/target/release/rgb-lightning-node
mkdir -p ~/metevo-mutinynet/node-a ~/metevo-mutinynet/node-b

$RLN ~/metevo-mutinynet/node-a --network signetcustom \
  --daemon-listening-port 3001 --ldk-peer-listening-port 9735 \
  --disable-authentication

# second terminal
$RLN ~/metevo-mutinynet/node-b --network signetcustom \
  --daemon-listening-port 3002 --ldk-peer-listening-port 9736 \
  --disable-authentication
```

The REST API listens on `0.0.0.0`. `--disable-authentication` is for this
test host only, with the ports closed to the LAN. To run without it, use
`scripts/mutinynet-node-auth.sh` (see its header for usage), which starts the
node with a root public key. Put the resulting biscuit token on the phone with
`RLN_NODE_BEARER_TOKEN=<token> ANDROID_SERIAL=<serial> node
scripts/push-remote-node-token.cjs`. The token never goes in `EXPO_PUBLIC_*`.

## 2. Init and unlock

Run these against each node (`NODE=http://127.0.0.1:3001`, then
`NODE=http://127.0.0.1:3002`). Pick a password per node and keep it out of
shell history (`read -rs PASSWORD`).

```bash
curl -s -X POST $NODE/init -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg p "$PASSWORD" '{password: $p}')" \
  > ~/metevo-mutinynet/mnemonic-$(basename $NODE).json
chmod 600 ~/metevo-mutinynet/mnemonic-*.json
```

`/init` returns `{"mnemonic": "..."}` once. Store it offline, then delete the
file. It is test money, but the same habit applies on mainnet.

```bash
curl -s -X POST $NODE/unlock -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg p "$PASSWORD" '{
        password: $p,
        indexer_url: "https://esplora.signet.kaleidoswap.com",
        proxy_endpoint: "rpcs://proxy.iriswallet.com/0.2/json-rpc",
        announce_addresses: []
      }')"
curl -s $NODE/networkinfo   # {"network":"SignetCustom","height":...}
```

`announce_addresses` is required by this RLN version; an empty list is fine
for private channels. No `bitcoind_rpc_*` fields are needed: the node follows
the chain through the Esplora indexer. After every restart the node comes back
locked, so repeat only the `/unlock` call.

## 3. Fund each node and create colored UTXOs

```bash
curl -s -X POST $NODE/address | jq -r .address
```

Send sats to that address from https://faucet.mutinynet.com (GitHub login
required, browser only). Mutinynet makes a block about every 30 seconds. Then:

```bash
curl -s -X POST $NODE/btcbalance -H 'Content-Type: application/json' \
  -d '{"skip_sync":false}' | jq

curl -s -X POST $NODE/createutxos -H 'Content-Type: application/json' \
  -d '{"up_to":true,"num":5,"size":32000,"fee_rate":2,"skip_sync":false}' | jq
```

RGB assets and RGB channels need these colorable UTXOs. After a block,
`POST /listunspents` with `{"settled_only":false,"skip_sync":false}` should
list them with `"colorable": true`.

## 4. Get USDT into a usable channel

This is the step with open questions. For A to receive USDT and B to pay, B
needs USDT on its side of a usable channel and A needs a route that ends with
USDT inbound. The only USDT source on Mutinynet is KaleidoSwap: the asset was
issued by them, so nobody else can mint more of it.

### Option 1: direct channel from B to A (preferred for M1)

Both nodes run on the same host, so they can open a channel between them and
the payment does not depend on the maker's routing.

1. Get USDT on-chain to node B. Create an RGB invoice on B:

   ```bash
   USDT_ID=$(curl -s https://api.signet.kaleidoswap.com/api/v1/market/assets \
     | jq -r '.assets[] | select(.ticker=="USDT") | .asset_id')
   curl -s -X POST http://127.0.0.1:3002/rgbinvoice -H 'Content-Type: application/json' \
     -d "$(jq -nc --arg a "$USDT_ID" '{min_confirmations:1, asset_id:$a, witness:false}')" | jq
   ```

   Someone who holds signet USDT has to pay that invoice. No USDT faucet is
   known and the maker's swap endpoints do not answer, so ask KaleidoSwap, or
   use the test asset below. After the transfer, run `POST /refreshtransfers`
   with `{"filter":[],"skip_sync":false}` on B until `POST /assetbalance` with
   `{"asset_id":"<USDT_ID>"}` shows the amount as `spendable`.

2. Connect B to A and open the channel from B (the test asset section has the USDm values):

   ```bash
   A_PUBKEY=$(curl -s http://127.0.0.1:3001/nodeinfo | jq -r .pubkey)
   curl -s -X POST http://127.0.0.1:3002/connectpeer -H 'Content-Type: application/json' \
     -d "{\"peer_pubkey_and_addr\":\"$A_PUBKEY@127.0.0.1:9735\"}"

   curl -s -X POST http://127.0.0.1:3002/openchannel -H 'Content-Type: application/json' \
     -d "$(jq -nc --arg peer "$A_PUBKEY@127.0.0.1:9735" --arg a "$USDT_ID" '{
           peer_pubkey_and_opt_addr: $peer,
           capacity_sat: 100000, push_msat: 10000000,
           asset_id: $a, asset_amount: 50000000, push_asset_amount: 0,
           public: false, with_anchors: true}')" | jq
   ```

   `asset_amount` is in raw units: 50000000 is 50 USDT at precision 6.
   `capacity_sat` must be at least `rgb_channel_capacity_min_sat` from
   `GET /nodeinfo`. `push_msat` gives A some BTC on its side, which it needs
   to pay back later, because every RGB HTLC also carries at least
   `rgb_htlc_min_msat`.

3. Wait for confirmations, then on both nodes:

   ```bash
   curl -s $NODE/listchannels | jq '.channels[] | {peer_pubkey, status, is_usable, asset_id, asset_local_amount, asset_remote_amount}'
   ```

   The channel must show `"is_usable": true` and the USDT asset id, with the
   USDT on B's local side.

### Option 2: one channel per node with the maker

This is the route the Rate app uses, and the one we need later for swaps. A
gets a channel where the maker holds USDT (USDT inbound for A). B gets USDT
on its own side, either from a channel bought with the asset on B's side or
from a BTC to USDT swap. B's payment then goes B, maker, A, so the maker has
to route RGB HTLCs between two of its channels. None of this could be checked
today, because the maker identity and LSPS1 endpoints timed out. When they
answer:

```bash
curl -s https://api.signet.kaleidoswap.com/api/v1/swaps/nodeinfo | jq
curl -s https://api.signet.kaleidoswap.com/api/v1/lsps1/get_info | jq
```

If they stay down, use the test asset section below. Use the pubkey and address from the first call in
`{"peer_pubkey_and_addr":"<pubkey>@<host>:<port>"}` for `/connectpeer`, and
read the LSPS1 options (channel size limits, which assets it sells) before
ordering. Write the real values into this file.

## Test asset when maker USDT is unavailable

On 2026-12-13 neither the maker nor a faucet could deliver USDT, so M1 ran
with our own NIA asset, issued on node B (the payer):

```bash
curl -s -X POST http://127.0.0.1:3002/issueassetnia -H 'Content-Type: application/json' \
  -d '{"amounts":[1000000000],"ticker":"USDM","name":"USDm","precision":6}' | jq
```

That is 1000 USDm at precision 6. Read the new `asset_id` from the answer
(or `POST /listassets`) and use it as `USDM_ID`. Then open a private channel
from B to A with 500 USDm on B's side and 10000 sat pushed to A:

```bash
curl -s -X POST http://127.0.0.1:3002/openchannel -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg peer "$A_PUBKEY@127.0.0.1:9735" --arg a "$USDM_ID" '{
        peer_pubkey_and_opt_addr: $peer,
        capacity_sat: 50000, push_msat: 10000000,
        asset_id: $a, asset_amount: 500000000, push_asset_amount: 0,
        public: false, with_anchors: true}')" | jq
```

The channel was usable after about 3 minutes. In `.env.local` set
`EXPO_PUBLIC_ASSET_TICKER=USDM`, `EXPO_PUBLIC_ASSET_ID=$USDM_ID` and
`EXPO_PUBLIC_ASSET_PRECISION=6`. The app then shows USDm, not USDT (test).

### Invoice relay

Run the local `utexo-lsp` container so that it listens on 127.0.0.1:8086. The
relay is a plain mailbox: it stores invoice requests and answers and never
calls a node, so it works across networks. On each phone run
`adb reverse tcp:8086 tcp:8086`. Phone config for remote mode needs
`rgbIndexerUrl` and `rgbProxyEndpoint`, plus `lspApiUrl` and `lspBearerToken`
only because the relay is used. Push it with `scripts/push-device-config.cjs`
and add each phone's node pubkey as a contact on the other phone.

### Install order: debug first, then release

The `regtestDebuggable` flag refuses non-regtest networks, so a release build
cannot receive the device config by itself. Do it in this order:

1. Install a debug build and push the device config (and token, if used).
2. Build the release APK:
   `NODE_ENV=production ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a`
3. Install the release APK over the debug one. The signing key is the same,
   so app data and the pushed config stay.

### adb reverse mapping

| Phone | Reverse rules |
| --- | --- |
| A (receiver, node A) | `tcp:3001 tcp:3001`, `tcp:8086 tcp:8086` |
| B (payer, node B) | `tcp:3001 tcp:3002`, `tcp:8086 tcp:8086` |

### Observed on 2026-12-13

- Bob (Doogee, node B) paid 20 USDm to Alice (Xiaomi 17, node A) through the
  relay. Balances afterwards: Bob 480, Alice 20.
- History and balance were correct after an app restart on the Doogee.
- Two bugs found and fixed on the way: the `run-as` quoting in
  `scripts/push-device-config.cjs` (the file never reached app storage and a
  token copy stayed in `/data/local/tmp`), and the relay client requiring
  bitcoind fields in remote mode.

### Open points

- The restart test on the Xiaomi and the node restart plus `/unlock` test
  (acceptance item 6) are not recorded yet.
- Real USDT needs signet USDT from KaleidoSwap, or working
  `/swaps/nodeinfo` and `/lsps1/get_info`. The LDK node from `/v2/nodes` is
  unverified as the RGB maker.
- The run used `--disable-authentication`. Running with biscuit auth
  (`scripts/mutinynet-node-auth.sh`) is not yet part of a recorded run.
- The in-person NFC path (section 7) was not exercised.

## 5. Check before touching the phones

```bash
node scripts/mutinynet-check.cjs --node http://127.0.0.1:3001 --node http://127.0.0.1:3002
```

The script only reads: maker assets and nodeinfo, the Esplora tip, and per
node `/nodeinfo`, `/networkinfo`, `/btcbalance` and `/listunspents` with
`skip_sync: true`, `/listassets` and `/listchannels`. It prints one
PASS/FAIL/WARN line per check and exits 1 on any FAIL. If the nodes run with
authentication, export `RLN_TOKEN`; it is sent as a bearer token and never
printed. `--maker-only` skips the nodes, `--help` lists the options.

Before the phone test every line should pass: network `SignetCustom`, height
within 3 blocks of Esplora, free colorable UTXOs, USDT known to the node and
a usable channel carrying USDT. A WARN on the maker nodeinfo is expected
while that endpoint is down and does not block Option 1.

## 6. App configuration

Put this in `.env.local` (gitignored). One build serves both phones:

```bash
EXPO_PUBLIC_WALLET_MODE=remote
EXPO_PUBLIC_RLN_NODE_URL=http://localhost:3001
EXPO_PUBLIC_WALLET_NETWORK=signet
EXPO_PUBLIC_ASSET_TICKER=USDT
EXPO_PUBLIC_ASSET_ID=<USDT asset_id from the maker>
EXPO_PUBLIC_ASSET_PRECISION=6
EXPO_PUBLIC_INVOICE_TRANSPORT=lsp
```

For the test asset use `USDM`, its asset id and precision 6.

When `EXPO_PUBLIC_ASSET_*` is empty the app falls back to
`EXPO_PUBLIC_RLN_USDM_TICKER` and `EXPO_PUBLIC_RLN_USDM_ASSET_ID`, and the
precision falls back to 8; when both asset ids are set they must match. Leave
`EXPO_PUBLIC_RLN_PEER_URI` empty for Option 1. `EXPO_PUBLIC_WALLET_NETWORK`
stays `signet`: the node runs `signetcustom`, and the app value only names
the network and the secure-store namespace. Restart Metro with `--clear`
after any `.env.local` change, since `EXPO_PUBLIC_*` values are inlined.

Map each phone to its own node, as in the regtest two-phone setup:

```bash
adb devices
adb -s <PHONE_A_SERIAL> reverse tcp:3001 tcp:3001   # node A
adb -s <PHONE_A_SERIAL> reverse tcp:8081 tcp:8081   # Metro
adb -s <PHONE_B_SERIAL> reverse tcp:3001 tcp:3002   # node B
adb -s <PHONE_B_SERIAL> reverse tcp:8081 tcp:8081
```

The left side is the phone's port and stays 3001 on both; the right side is
the host port of that phone's node. If you moved the nodes to other host
ports in step 1, change only the right side. A release APK needs no Metro,
so the 8081 rules apply to debug builds only; the relay needs 8086 (see the
test asset section).

## 7. How phone B gets phone A's invoice

The voice flow ("send 20 dollars to A") does not talk to A's node. The payer
app resolves the contact to a node pubkey and asks the METEVO LSP relay
(`/metevo/invoice-request`, see `docs/invoice-relay.md`).
`src/hooks/usePaymentFlow.ts` always goes through `loadRelayClient()`, which
reads `lspApiUrl` and `lspBearerToken` from the device config. There is no
screen to paste or scan a BOLT11 invoice; the QR scanner reads contact cards
only.

Two ways work without the regtest stack:

1. Relay (used on 2026-12-13). The `utexo-lsp` relay routes only store
   requests and answers. Setup is in the test asset section above.
2. In-person tap, no LSP. Phone A opens the receive card, creates the invoice
   on node A, opens a Wi-Fi Direct group and emulates an NFC tag. Phone B taps,
   fetches the invoice over the group socket, decodes it with node B and pays
   through node B (`src/components/intent-cards/ReceiveRequestCard.tsx`,
   `src/hooks/useInPersonPayment.ts`). It needs the native debug APK and NFC
   on both phones (`docs/testing/nfc-device-check.md`). Not yet tried on
   Mutinynet.

For a quick node-level check without the app, create the invoice on A and pay
it from B in the shell. This proves the channel, not M1:

```bash
ASSET_ID=$USDT_ID   # or $USDM_ID
MIN_MSAT=$(curl -s http://127.0.0.1:3001/nodeinfo | jq .rgb_htlc_min_msat)
INVOICE=$(curl -s -X POST http://127.0.0.1:3001/lninvoice -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg a "$ASSET_ID" --argjson m "$MIN_MSAT" \
        '{amt_msat:$m, expiry_sec:3600, asset_id:$a, asset_amount:1000000}')" | jq -r .invoice)
curl -s -X POST http://127.0.0.1:3002/sendpayment -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg i "$INVOICE" '{invoice:$i}')" | jq
```

`asset_amount: 1000000` is 1 unit at precision 6.

## 8. M1 acceptance

Record the build SHA, both node pubkeys, phone models and the result of each
line. Do not record invoices, payment hashes, mnemonics or tokens.

1. `node scripts/mutinynet-check.cjs --node <A> --node <B>` exits 0.
2. Both phones open in `remote` mode, the header reads "Wallet connected" and
   the balance card shows the configured asset (`USDT (test)`, or `USDm` for the test asset).
3. Phone A creates a 1 USDT invoice. The review on phone B shows 1.00 of the
   configured asset, payee node A and the expiry, and the voice says "USDT".
4. Phone B confirms and the payment settles. On the channel, node A's
   `asset_local_amount` rises by 1000000 and node B's falls by the same
   amount.
5. Both phones show the payment in history with the same amount.
6. Force-stop the app on both phones and reopen: balances and history are
   unchanged. Then stop both nodes, start them, `/unlock`, reopen the app and
   check again.
7. Nothing on the phones or in `.env.local` contains the node password,
   mnemonic or bearer token.

## Cleanup

Stop the nodes with Ctrl-C (they shut LDK down cleanly) and remove the
`adb reverse` rules with `adb -s <serial> reverse --remove-all`. Keep the data
directories if you want to reuse the channel: they hold the channel state,
and deleting them while a channel is open loses the funds in it.
