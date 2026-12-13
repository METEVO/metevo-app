# M1 on Mutinynet: USDT invoice between two phones

Milestone M1 runs the METEVO app in `remote` mode against two
`rgb-lightning-node` daemons on Mutinynet (KaleidoSwap's custom signet).
Phone A creates a USDT invoice, phone B pays it over Lightning, and both
phones still show the right balance and history after a restart. Swaps are
not part of M1.

The asset is KaleidoSwap's signet USDT. The app shows it as `USDT (test)` and
the voice says `USDT`. It is not USDm and not Tether USD₮.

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

If something already listens there (a KaleidoSwap docker node, the regtest
stack), pick other host ports, for example 3201/9835 and 3202/9836, and use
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
test host only, with the ports closed to the LAN. On any other machine start
the node with `--root-public-key <hex>` instead and put the biscuit token on
the phone with `RLN_NODE_BEARER_TOKEN=<token> ANDROID_SERIAL=<serial> node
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

Send sats to that address from https://faucet.mutinynet.com. Mutinynet makes
a block about every 30 seconds. Then:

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

   Someone who holds signet USDT has to pay that invoice. Not known yet:
   whether KaleidoSwap runs a USDT test faucet, or whether a maker order
   with the `RGB_L1` route (listed in `/api/v1/market/pairs`) can deliver to
   an RGB invoice. Ask KaleidoSwap, or wait for the Phase 2 swap flow.
   After the transfer, run `POST /refreshtransfers` with
   `{"filter":[],"skip_sync":false}` on B until `POST /assetbalance` with
   `{"asset_id":"<USDT_ID>"}` shows the amount as `spendable`.

2. Connect B to A and open the channel from B:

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

Use the pubkey and address from the first call in
`{"peer_pubkey_and_addr":"<pubkey>@<host>:<port>"}` for `/connectpeer`, and
read the LSPS1 options (channel size limits, which assets it sells) before
ordering. Write the real values into this file.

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
ports in step 1, change only the right side.

## 7. How phone B gets phone A's invoice

The voice flow ("send 20 dollars to A") does not talk to A's node. The payer
app resolves the contact to a node pubkey and asks the METEVO LSP relay
(`/metevo/invoice-request`, see `docs/invoice-relay.md`).
`src/hooks/usePaymentFlow.ts` always goes through `loadRelayClient()`, which
reads `lspApiUrl` and `lspBearerToken` from the device config, so without a
relay the request fails. There is no screen to paste or scan a BOLT11
invoice; the QR scanner reads contact cards only.

Two ways work without the regtest stack:

1. In-person tap, no LSP. Phone A opens the receive card and starts the
   local receive: it creates the invoice on node A, opens a Wi-Fi Direct
   group and emulates an NFC tag. Phone B taps, fetches the invoice over the
   group socket, decodes it with node B and pays through node B
   (`src/components/intent-cards/ReceiveRequestCard.tsx`,
   `src/hooks/useInPersonPayment.ts`). It needs the native debug APK and NFC
   on both phones (`docs/testing/nfc-device-check.md`). Use this path for the
   M1 acceptance run.
2. Relay only. The relay routes in `utexo-lsp` store requests and answers and
   never call a node, so the same relay can serve Mutinynet phones. But
   `./regtest.sh lsp` attaches the container to the regtest docker network
   and sets `LSP_BASE_URL=http://rln-alice:3001`, and nobody has tested
   whether `utexo-lsp` starts when that node is missing. To try it, run the
   container with the same environment minus `--network`, run
   `adb reverse tcp:8080 tcp:8080` on both phones, and provision
   `lspApiUrl`/`lspBearerToken` with `scripts/push-device-config.cjs`. Add
   each phone's node pubkey as a contact on the other phone.

For a quick node-level check without the app, create the invoice on A and pay
it from B in the shell. This proves the channel, not M1:

```bash
MIN_MSAT=$(curl -s http://127.0.0.1:3001/nodeinfo | jq .rgb_htlc_min_msat)
INVOICE=$(curl -s -X POST http://127.0.0.1:3001/lninvoice -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg a "$USDT_ID" --argjson m "$MIN_MSAT" \
        '{amt_msat:$m, expiry_sec:3600, asset_id:$a, asset_amount:1000000}')" | jq -r .invoice)
curl -s -X POST http://127.0.0.1:3002/sendpayment -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg i "$INVOICE" '{invoice:$i}')" | jq
```

`asset_amount: 1000000` is 1 USDT.

## 8. M1 acceptance

Record the build SHA, both node pubkeys, phone models and the result of each
line. Do not record invoices, payment hashes, mnemonics or tokens.

1. `node scripts/mutinynet-check.cjs --node <A> --node <B>` exits 0.
2. Both phones open in `remote` mode, the header reads "Wallet connected" and
   the balance card shows `USDT (test)`, never `USDm`.
3. Phone A creates a 1 USDT invoice. The review on phone B shows 1.00 USDT
   (test), payee node A and the expiry, and the voice says "USDT".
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
