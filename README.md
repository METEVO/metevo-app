<div align="center">

<img src="src/assets/logo_lockup_dark.svg" alt="METEVO" height="72" />

# METEVO

**Voice-Native, Screen-Free Self-Custodial Wallet for Bitcoin L2 (RGB & USDm)**

![Status](https://img.shields.io/badge/status-alpha-orange)
![Network](https://img.shields.io/badge/network-regtest%20%7C%20signet-blue)
![Expo](https://img.shields.io/badge/Expo-57-000020?logo=expo)
![React Native](https://img.shields.io/badge/React%20Native-0.86-61DAFB?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript)
![RGB](https://img.shields.io/badge/RGB-USDm-8A2BE2)
![Lightning](https://img.shields.io/badge/Lightning-rgb--lightning--node-F7931A?logo=lightning)
![QVAC](https://img.shields.io/badge/AI-QVAC%20on--device-00B386)
![License](https://img.shields.io/badge/license-not%20specified-lightgrey)

</div>

---
**Contents:** [Origin](#-origin) · [Overview](#-overview--project-summary) · [Quick Start](#-hackathon-testing--quick-start-guide) · [What works](#-what-currently-works) · [What is mocked](#-what-is-currently-mocked) · [Alpha test results](#-alpha-test-results) · [Limitations](#️-known-limitations--architectural-constraints) · [Roadmap](#-roadmap) · [Vision](#-vision--mission) · [Previous work](#-previous-work)

## 🌍 Origin

METEVO was born at the **Agentic Dollars Hackathon** at **BLOX Space** (Turin), in collaboration with the **RGB Protocol Association**, **Tether** and **UTEXO**. It has since grown organically through the contributors below — experimentation, protocol testing and a shared belief that a wallet should work for people who cannot read or see a screen.

Official references:

- QVAC (on-device AI): [docs.qvac.tether.io](https://docs.qvac.tether.io/ecosystem/)
- WDK (Tether Wallet Development Kit): [docs.wdk.tether.io](https://docs.wdk.tether.io/)
- RGB Protocol: [docs.rgb.info](https://docs.rgb.info/)
- UTEXO `rgb-lightning-node`: [github.com/UTEXO-Protocol/rgb-lightning-node](https://github.com/UTEXO-Protocol/rgb-lightning-node)
- KaleidoSwap (RGB Lightning DEX, swap reference): [docs.kaleidoswap.com](https://docs.kaleidoswap.com/) · [specs](https://github.com/kaleidoswap/specs)

In-repo docs: [invoice relay](docs/invoice-relay.md) · [NFC device check](docs/testing/nfc-device-check.md) · [USDm purchase](docs/testing/usdm-purchase.md)

## 🚀 Overview / Project Summary

METEVO is an early-stage project. It was born at the Agentic Dollars Hackathon at BLOX Space in Turin, run with the RGB Protocol Association, Tether and UTEXO, and its contributors keep building it.

References: [QVAC SDK](https://docs.qvac.tether.io/sdk/) · [Wallet Development Kit](https://docs.wdk.tether.io/) · [RGB Protocol](https://docs.rgb.info/) · [UTEXO rgb-lightning-node](https://github.com/UTEXO-Protocol/rgb-lightning-node)

### Team METEVO

| Member | Role | GitHub | Linkedin |
| --- | --- | --- | --- |
| Sevgi | UX/UI, brand & marketing, customer reach-out |  | [@sevgiaydogann](https://www.linkedin.com/in/sevgiaydogann) |
| Andrea | Skeleton wireframe, code review, LSP & node infrastructure | [@ABallarini](https://github.com/ABallarini) | [@andrea-ballarini](https://www.linkedin.com/in/andrea-ballarini/) |
| Zeynep | AI workflow: on-device STT/LLM tuning, multilingual intents | [@ulassude](https://github.com/ulassude) | [@Zeynep](https://www.linkedin.com/in/zeynep-sude-ulas-b7b8a31ba) |
| Edi | Marketability, frontend implementation, protocol | [@bc1edi](https://github.com/bc1edi) | [@Edi](https://www.linkedin.com/in/edi-de-rosa-12302290) |

### The idea

Financial-inclusion tools often fail because they replicate desktop paradigms on mobile devices: seed phrases, hexadecimal hashes and multi-screen flows lock out low-literacy and visually impaired users. METEVO turns the smartphone into a voice-native, screen-free, self-custodial wallet for USDm on Bitcoin's RGB layer: the user speaks naturally, an entirely on-device AI pipeline (speech-to-text, QVAC/Qwen intent parsing, spoken read-back) understands the request, a single confirmation card keeps the human in charge and a real RGB-over-Lightning transfer settles on Bitcoin. The current build understands English only. Voice audio and transcripts never leave the phone; the relay sees only the recipient's node pubkey and the requested amount.

### Stack

- React Native + Expo (debug APK hosting the QVAC voice stack; Expo Go runs the `mock` mode only)
- Working today: the on-device QVAC voice pipeline (Whisper STT → Qwen intent → spoken replies, nothing leaves the phone), real RGB-over-Lightning USDm payments between two phones, and the phone-to-phone **invoice relay**: say *"send 20 dollars to Bob"* and Bob's phone opens the request; only after he taps **Create invoice** does his node produce it. Payments confirm with biometrics when the phone has a screen lock, and settle with haptic + spoken feedback in the design-v3 interface (light/dark, tablet-friendly).
- TypeScript typecheck passes; 60 Jest test files (59 unit + 1 integration) cover the client. The HCE routing script test needs `bash` (Linux/WSL). The two-node payment flow runs as an automated integration test against the regtest stack.

### RGB Lighting Stack used

| Piece | Role | Why it is central, not decorative |
|---|---|---|
| **RGB** | The settlement layer of the core flow. | Outside `mock` mode, a send is an **RGB transfer of a USDm test asset** over Lightning. |
| **QVAC** | The interface itself. | A local model turns the speech transcript into a structured intent (`intent`, `amount`, `currency`, `recipient`, `timeframe`, `limit`, `purpose`, `target_layer`). The app then decides whether to show a card or ask a follow-up question. Models are downloaded on first use; inference runs on the phone. |
| **WDK** | Self-custodial keys + UTXO management that RGB transfers attach to. | Used for interaction from the mobile wallet app |

## 📱 Hackathon Testing & Quick Start Guide

### Run it: the path tested for the alpha (`wdk` + `bare`)

This is the setup used for the alpha tests on 10 December 2026, with three Android phones (Doogee T40 Pro, Xiaomi 17, Xiaomi 11). Each phone runs its own RGB Lightning node inside the app (`wdk` mode, Bare worklet). All phones open a USDm channel with one regtest node on the computer, called "the bank" below, and they ask each other for invoices through the METEVO LSP relay. The Docker `remote` quickstart in the next section was not re-run.

What runs on the computer, and the port each phone reaches through `adb reverse`:

| Service | Where it comes from | Port |
| --- | --- | --- |
| bitcoind (regtest) + electrs Esplora | `compose.wasm-infra.yaml` in `rgb-lightning-node/bindings/wasm-sdk` | 19443 (RPC), 3002 (Esplora) |
| RGB proxy | same compose file | 3005 |
| VSS server (encrypted node backup) | `vss-server` image with its PostgreSQL | 8082 |
| METEVO LSP relay | `utexo-lsp` image, host network | 8086 |
| Bank node | `rgb-lightning-node` binary (`af03c7f`), started with `--enable-virtual-channels-v0` | 9803 (peer), 3201 (API, computer only) |

The LSP container reads `APAY_BEARER_TOKEN`, `SERVER_ADDR`, `LSP_BASE_URL`, `SUPPORTED_ASSET_IDS`, `DEFAULT_CHANNEL_CAPACITY_SAT`, `DEFAULT_CHANNEL_ASSET_AMOUNT`, `MIN_CONFIRMATIONS`, `CRON_EVERY` and `RGB_INVOICE_TRANSPORT_ENDPOINTS`. The bank must be unlocked after every start (`POST /unlock` on port 3201) with the Esplora indexer and the RGB proxy above.

1. Build the release APK with the regtest test hooks (it stays debuggable, so `run-as` can write the device config):

   ```bash
   npm install
   npm run bundle:qvac
   export EXPO_PUBLIC_WALLET_MODE=wdk EXPO_PUBLIC_WALLET_TRANSPORT=bare EXPO_PUBLIC_WALLET_NETWORK=regtest
   npm run bundle:wallet
   cd android && NODE_ENV=production ./gradlew :app:assembleRelease \
     -Pmetevo.regtestDebuggable=true -PreactNativeArchitectures=arm64-v8a
   adb -s <SERIAL> install -r app/build/outputs/apk/release/app-release.apk
   ```

2. Wire the phone to the computer:

   ```bash
   for port in 3002 3005 8082 8086 9803 19443; do adb -s <SERIAL> reverse tcp:$port tcp:$port; done
   ```

   A phone on wireless debugging works the same way after `adb connect <ip>:<port>`.

3. Write the device config. Copy `scripts/device-wallet-config.example.json` to `scripts/device-wallet-config.json` and fill in `lspApiUrl` (`http://127.0.0.1:8086`), `lspBearerToken` (the LSP's `APAY_BEARER_TOKEN`), `lspPeerUri` (`<bank pubkey>@127.0.0.1:9803`), the bitcoind RPC fields, `rgbIndexerUrl` (`127.0.0.1:3002`; an address without a scheme is read as Esplora), `rgbProxyEndpoint` (`rpc://127.0.0.1:3005/json-rpc`), `vssUrl` (`http://127.0.0.1:8082/vss`, with `vssAllowHttp: true`) and `enableVirtualChannelsV0: true`. Then run `node scripts/push-device-config.cjs`.

4. Open the app. It creates a wallet on first launch, connects to the bank and waits until the USDm channel is usable ("Opening your USDm channel…"). Send USDm from the bank to the phone's node to give it a balance.

5. Add the other phones as contacts with a contact link, `metevo://contact?v=1&name=Alice&node=<node pubkey>`. Paste it in Contacts, or open it with `adb -s <SERIAL> shell am start -a android.intent.action.VIEW -d '<link>'`. The bank's `listpeers` shows each phone's node pubkey. Then use Send money or the voice button. The other phone gets an "Invoice request" card, taps Create invoice, and the payer confirms.

If the app was closed without shutting down (force stop, crash), the next start says "This wallet is marked as open on another phone". Tap "Use the wallet on this phone" to continue.

### Run it: two phones on a local regtest network (Docker, `remote` mode)
These steps have not been re-run for the alpha. The quickstart uses `remote`: each phone is backed by its own [rgb-lightning-node](https://github.com/UTEXO-Protocol/rgb-lightning-node) (RLN) daemon, reached over its REST API (`EXPO_PUBLIC_WALLET_MODE=remote`). Both nodes, the bitcoind/electrs chain backend and the RGB proxy run in Docker. The on-device Bare path is `wdk` + `bare` (the node runs in a native Bare worklet) and requires a custom native APK, not Expo Go. The app talks to the wallet only through `WalletSessionGateway`, so switching the env changes no screens.

The app boots straight into the home shell: there is no sign-in. If no wallet exists, the `wdk` path quietly creates one behind the device lock; the `remote` path uses the node as the wallet. The wallet connects by itself on launch (biometrics are opt-in via `EXPO_PUBLIC_WALLET_AUTH`). The English QVAC voice agent (Whisper + Qwen, driven by `src/ai/qvacRuntime.ts`) downloads and loads its models on the first hold; the first turn shows download progress (Qwen is about 382 MB).

| `EXPO_PUBLIC_WALLET_MODE` | Keys live on | Use |
| --- | --- | --- |
| `mock` | nowhere (simulated) | Expo Go UI demos |
| `remote` | the RLN daemon | real payments today, two phones on regtest |
| `wdk` | the phone (WDK + Bare worklet) | on-device Bare worklet; requires a native APK |

#### Prerequisites

- Node 22.21 or newer (the Bare bundler requires it) + npm, `git`, `python3`, Docker with Compose v2, `jq`, `openssl`, `curl` (Linux or WSL).
- Android SDK (`adb`). Two Android phones with USB debugging, or one phone plus an emulator.
- The sibling LSP repository, cloned next to this checkout (the `lsp-build` step expects it):

  ```bash
  git clone https://github.com/UTEXO-Protocol/utexo-lsp ../utexo-lsp
  ```

- An RLN Docker image built from the UTEXO fork, at the same sources as the `openapi.yaml` the app codes against. Images built from June 2026 sources never lock in RGB channels (they stay `Opening`). The September 2026 line (`af03c7f`) works:

  ```bash
  git clone https://github.com/UTEXO-Protocol/rgb-lightning-node
  cd rgb-lightning-node
  git checkout af03c7f
  git submodule update --init --recursive
  docker build -t rgb-lightning-node:latest .
  ```

#### 1. Start the regtest stack

```bash
cd infra/regtest
./regtest.sh up          # first run writes .env with random secrets (gitignored, mode 600)
./regtest.sh bootstrap   # init + unlock + fund alice and bob, issue USDM, open alice->bob channel
python3 lan_proxy.py &   # re-expose the node APIs to the LAN (run in the background)
./regtest.sh status      # balances, channel, and the adb lines for step 3
```

- `bootstrap` is idempotent, so a rerun changes nothing. Node mnemonics go to `infra/regtest/.secrets/` (gitignored, mode 600) and are never printed.
- **Alpha funding only.** `bootstrap` mines regtest coins to both nodes, issues a test USDM NIA asset and opens the channel. The 400/100 USDm balances and channel liquidity are scripted demo values, not real USDm and not production liquidity.
- The channel starts with alice holding 400 USDm and bob 100 USDm, so both phones can pay. You can change this in `.env` (`CHANNEL_*`).
- Only the two node APIs are published. Docker binds them to loopback
  (`127.0.0.1:3111` alice, `127.0.0.1:3112` bob) because docker's published
  ports do not receive inbound LAN traffic under WSL mirrored networking;
  `python3 infra/regtest/lan_proxy.py` re-exposes them on plain
  `0.0.0.0:3101`/`0.0.0.0:3102` sockets, which mirrored networking does
  deliver. Phones reach the node over Wi-Fi at the host's LAN IP
  (`EXPO_PUBLIC_RLN_NODE_URL=http://<host-ip>:3101`), with `adb reverse` as
  the USB fallback. They run without authentication, so do not expose them
  beyond the demo LAN.
- After a restart (`./regtest.sh down` then `up`), nodes come back locked. Run `./regtest.sh unlock`.
- `./regtest.sh reset` wipes all chain and node data.

#### 1b. Start the invoice relay (the METEVO LSP)

Phone-to-phone payments go through the METEVO LSP, the `utexo-lsp` repository kept as a sibling of this one (`metevo-hack/metevo-app` + `metevo-hack/utexo-lsp`):

```bash
./regtest.sh lsp-build    # builds ../../../utexo-lsp into the utexo-lsp:latest image
./regtest.sh lsp          # serves the invoice relay on 127.0.0.1:8080 (SQLite in a named volume)
```

`lsp-build` must be rerun after any change to the `utexo-lsp` sources. `./regtest.sh up` generates `METEVO_LSP_APAY_TOKEN` in `infra/regtest/.env`; the phone gets the same value in step 2.

The relay binds to `127.0.0.1:8080`; `adb reverse tcp:8080 tcp:8080` gives each phone USB access. For Wi-Fi, forward the port yourself on the demo LAN only: the bearer token is the only gate.

#### 2. Configure and install the app (one build for both phones)

Back at the repo root, install the JS dependencies if you have not yet:

```bash
cd ../..
npm install
```

Create `.env.local` (gitignored):

```bash
EXPO_PUBLIC_WALLET_MODE=remote
EXPO_PUBLIC_RLN_NODE_URL=http://127.0.0.1:3001
EXPO_PUBLIC_WALLET_NETWORK=regtest
```

`3001` is the phone-side port each `adb reverse` line in step 3 maps to that phone's own node, so both phones keep the same URL. On Wi-Fi, point the URL at the host's LAN IP and the `lan_proxy.py` port instead (`http://<host-ip>:3101`).

This example uses `remote`. For the on-device Bare path, set `EXPO_PUBLIC_WALLET_MODE=wdk` and `EXPO_PUBLIC_WALLET_TRANSPORT=bare` in `.env.local`, build the native APK, and push the device config. In `scripts/device-wallet-config.json`, write an Electrum indexer with its scheme (`tcp://host:port`); an address without one is treated as Esplora.

Both phones use the same URL. `adb reverse` decides which node each one reaches. Build and install the debug APK on both devices:

```bash
npm install            # use install for the alpha; the lock file is being refreshed
npm run bundle:qvac    # QVAC voice worker: the build stops with a clear error without it
npm run bundle:wallet  # Bare wallet worklet bundle: generated, never committed (needs Node 22.21+)
cd android && NODE_ENV=development ./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a
adb -s <ALICE_SERIAL> install -r app/build/outputs/apk/debug/app-debug.apk
adb -s <BOB_SERIAL>   install -r app/build/outputs/apk/debug/app-debug.apk
```

(An x86_64 emulator needs `-PreactNativeArchitectures=x86_64`.)

Provision the relay credentials into each phone. Copy `scripts/device-wallet-config.example.json` to `scripts/device-wallet-config.json` (gitignored), set `lspApiUrl` to `http://127.0.0.1:8080` (USB; use the host LAN IP for Wi-Fi) and `lspBearerToken` to the same value as `METEVO_LSP_APAY_TOKEN`, then:

```bash
ANDROID_SERIAL=<ALICE_SERIAL> node scripts/push-device-config.cjs
ANDROID_SERIAL=<BOB_SERIAL>   node scripts/push-device-config.cjs
```

Keep the token out of `EXPO_PUBLIC_*`, which ships inside the APK. In this alpha it can only be provisioned into a debuggable build; a release APK has no per-device token path yet. Finally add the contact you will pay: **Contacts → Add contact**, name `Bob`, node pubkey from `./regtest.sh status`. The spoken name resolves to that pubkey locally - the relay never sees names.

#### Voice models when the QVAC hub is unreachable

By default the QVAC voice agent resolves Whisper and the Qwen LLM from the QVAC model registry and downloads them on first use. On networks where that hub is unreachable (TLS interception, offline demo rigs), sideload instead:

```bash
# .env.local — a value ending in .bin/.gguf selects a local file instead of a registry preset
EXPO_PUBLIC_QVAC_WHISPER_MODEL_ENGLISH=en-small.bin
EXPO_PUBLIC_QVAC_LLM_MODEL_FILE=Qwen3-0.6B-Q4_0.gguf

# copy models/whisper/*.bin into the app sandbox (needs a debuggable build)
ANDROID_SERIAL=<SERIAL> node scripts/push-whisper-models.cjs
```

The Qwen LLM sideloads from `<documents>/models/qwen/<EXPO_PUBLIC_QVAC_LLM_MODEL_FILE>` (mirroring the whisper layout). Take the exact build the runtime pins (same file the registry download would fetch):

```bash
mkdir -p models/qwen
curl -L -o models/qwen/Qwen3-0.6B-Q4_0.gguf \
  'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf'
ls -l models/qwen/Qwen3-0.6B-Q4_0.gguf   # expect 382,156,480 bytes (~382 MB)
```

Then push it into the app sandbox:

```bash
adb -s <SERIAL> shell run-as app.metevo.wallet mkdir -p files/models/qwen
adb -s <SERIAL> push models/qwen/Qwen3-0.6B-Q4_0.gguf /data/local/tmp/
adb -s <SERIAL> shell run-as app.metevo.wallet cp /data/local/tmp/Qwen3-0.6B-Q4_0.gguf files/models/qwen/
adb -s <SERIAL> shell run-as app.metevo.wallet rm /data/local/tmp/Qwen3-0.6B-Q4_0.gguf
```

The SDK validates every sideloaded model before use, so a wrong file fails loudly instead of silently. On networks where the downloads work, none of this is needed: Whisper comes from the QVAC registry, and the LLM comes from Hugging Face with a file size check.

#### 3. Wire each phone to its own node

```bash
adb -s <ALICE_SERIAL> reverse tcp:3001 tcp:3111
adb -s <ALICE_SERIAL> reverse tcp:8081 tcp:8081
adb -s <ALICE_SERIAL> reverse tcp:8080 tcp:8080
adb -s <BOB_SERIAL>   reverse tcp:3001 tcp:3112
adb -s <BOB_SERIAL>   reverse tcp:8081 tcp:8081
adb -s <BOB_SERIAL>   reverse tcp:8080 tcp:8080
```

Bob's reverse maps the phone's `3001` to the host's `3112` (bob's node), so the same `EXPO_PUBLIC_RLN_NODE_URL` works on both phones. `./regtest.sh status` prints these lines with the serials left as placeholders.

`adb devices` lists the serials. An emulator also works with `adb reverse`, so use the same lines with its serial.

#### 4. Start Metro and open the wallets

```bash
npx expo start --port 8081 --clear   # --clear after any .env.local change: EXPO_PUBLIC_* is inlined
```

On each phone the app opens straight into the home shell — no sign-in, no wallet picker. The wallet connects by itself and the header reads "Wallet connected". With the default `CHANNEL_*` values, Alice shows 400.00 USDm and Bob 100.00 USDm. The mic is always tappable: the first hold downloads and loads the voice models (progress appears on the voice line) before transcribing.

#### 5. Pay between the two wallets by voice

Say **"send 20 dollars to Bob"** on Alice's phone (hold the mic). The app resolves Bob's contact pubkey locally and asks the LSP to relay the invoice request; Bob's phone opens an **Invoice request from Bob** card on its own while the METEVO app is open in the foreground. An unanswered request expires in 10 minutes. After Bob taps **Create invoice**, Alice's phone shows the review card — **Confirm payment** plus the fingerprint settles it when the phone has a screen lock (without one, the Confirm tap alone authorizes). The 2 s transfer watcher detects settlement; the balance card refreshes within `EXPO_PUBLIC_WALLET_STATUS_POLL_MS` (default 10 s).

Drive Bob's side from the shell instead of a second phone:

```bash
cd infra/regtest
./regtest.sh relay-answer bob          # create the invoice on bob's node for the pending request
./regtest.sh relay-request alice 20    # 20 USDm: bob asks alice; alice's phone opens the request card
./regtest.sh relay-await <request_id>  # print the invoice alice delivered
./regtest.sh pay bob <invoice>         # settle it; alice's balance moves
```

The direct path (no relay, no second phone) still works:

```bash
INVOICE=$(./regtest.sh invoice bob 100000000)   # 100,000,000 base units = 1 USDm (precision 8)
./regtest.sh pay alice "$INVOICE"
```

The relay contract, routes and demo walkthrough: [docs/invoice-relay.md](docs/invoice-relay.md). The same gateway flow runs as an automated test:

```bash
METEVO_IT_ALICE_URL=http://127.0.0.1:3111 METEVO_IT_BOB_URL=http://127.0.0.1:3112 npx jest tests/integration
```

#### 6. Offline behaviour

When a phone's node is unreachable, for example after `docker compose stop rln-alice`, the header reads **Wallet offline** and the home panel reads **Wallet unavailable**. The home screen keeps the last known balances and blocks new payments until the node is back; an already-open card stays visible with a reconnect banner. When the node returns (`start` + `./regtest.sh unlock`), the next poll restores everything without reopening the wallet.

#### Remote node with authentication (beyond local testing)

Put the node behind HTTPS (required: the env schema rejects `http://` when `EXPO_PUBLIC_METEVO_ENV=prod`). Start it with `--root-public-key` and mint a biscuit token per phone. The token is never put in `.env`, because `EXPO_PUBLIC_*` values ship inside the APK. Provision it into the app sandbox instead:

```bash
RLN_NODE_BEARER_TOKEN=<token> ANDROID_SERIAL=<serial> node scripts/push-remote-node-token.cjs
```

The node holds the keys, so anyone who can reach its API controls the wallet. Release builds require `https://` for the node and the LSP, and `rpcs://` for the RGB proxy (`EXPO_PUBLIC_METEVO_ENV=prod`).

## ✅ What Currently Works

Verified in code and covered by Jest tests; device-dependent steps were exercised on two Android phones where noted in `docs/testing/`.

- Two Android phones on local regtest: voice **send**, **receive**, **balance**, **transaction history** and **spending summary**, with a confirmation card before every payment.
- Real RGB-over-Lightning USDm settlement between two nodes, including the phone-to-phone **invoice relay** (payer asks, recipient creates the invoice on its own node).
- On-device voice pipeline: Whisper STT + Qwen intent parsing, English, with spoken replies through the system voice. No audio or intent leaves the phone.
- Contacts with QR and NFC exchange, direct peer payments, offline banner and automatic reconnect.
- Two wallet runtimes: `remote` (an RLN daemon over REST) and `wdk` + `bare` (the node inside a Bare worklet on the phone, custom APK). The Bare path links and runs on device; the final post-fix end-to-end device acceptance is still listed in `docs/known-issues/wallet-bare-android-crash.md`.

## 🧪 What Is Currently Mocked

Everything below is explicitly labelled in code and must not be read as production behaviour.

- **`EXPO_PUBLIC_WALLET_MODE=mock`**: simulated balances, payments, transfers and relay for Expo Go/UI demos. It never touches the secure store or a real node (`src/services/metevo/wallet-gateway.ts`).
- **Demo contact** (`EXPO_PUBLIC_DEMO_CONTACT_RELAY=true`): "Ask for METEVO contact" returns a made-up, payable contact. Off by default.
- **Local-link mock** for in-person NFC/Wi-Fi Direct on devices without the native module (Expo Go).
- **History and spending** are the local journal of payments this phone saw settle, not a chain indexer.
- **Regtest funding** is scripted: the miner funds both nodes, a test USDM NIA asset is issued and the channel is opened by `./regtest.sh bootstrap`. It is not real USDm and not production liquidity.
- **USDm purchase** (`EXPO_PUBLIC_REAL_USDM_PURCHASE`, default off) is a real sats → USDm flow through the LSP, but device acceptance is still pending (`docs/testing/usdm-purchase.md`).
- **No USDm ↔ BTC swap** and no orderbook. The "swap" intent currently opens the Buy USDm card; if the purchase flag is off it says so.

## 🔬 Alpha test results

Checked on 10 December 2026 on a computer: TypeScript typecheck, the Jest suites (the two-node integration test is skipped without a running regtest stack) and the Android unit tests; on a clean copy, `npm install`, both bundles and the debug APK build (`arm64-v8a`).

Checked the same day on three phones (Doogee T40 Pro, Xiaomi 17, Xiaomi 11), each running its own node in the app (`wdk` + `bare`), on a local regtest network with test money. The setup is in [the alpha path](#run-it-the-path-tested-for-the-alpha-wdk--bare):

- new wallet, USDm channel, contacts from a contact link;
- payments between two phones through the invoice relay, including the whole balance and two payers to one phone;
- a payment started by voice;
- in-person payments over NFC and Wi-Fi Direct, with the payer on a USB link to the test bank;
- refusal of an invoice with the wrong payee or amount;
- recovery after the connection, the LSP or the bank came back.

Fixed after that test run and checked on the Doogee T40 Pro: the voice crash on that phone (the model now runs on the CPU), a paid invoice paid a second time, a junk answer reaching the review screen, two people paying each other at the same time, a request hidden behind History or behind a payment waiting for an answer, a payment missing from history when the payer closed the app, the Done button off screen, in-person payments offered on a phone without NFC, a request above the balance, and the "Opening your USDm channel" message when the bank was unreachable.

### Known problems

- After the app was closed without shutting down (force stop, crash, or Android freeing memory), you have to tap "Use the wallet on this phone". The voice models are now unloaded when the app goes to the background, so Android closes it less often.
- Anyone with the shared relay token can read requests, decline them or send them under a contact's name. This needs a change on the LSP.
- Cancel on the payer does not withdraw the request: the other phone can still see it until it expires. This also needs an LSP endpoint.
- The app refuses an invoice that is older than the request, but the LSP itself does not refuse a payment hash it has already seen.
- Send money takes whole dollars only, because the relay accepts whole amounts; Receive money takes cents.
- In-person payments are routed through the LSP, and the payer does not verify who is being paid.
- Sending bitcoin (sats) is not available yet.

### Not verified

- A set of voice commands spoken by a person;
- in-person payments against an LSP reachable over the internet;
- phone reboot, expired invoices, buying USDm;
- the Docker `remote` quickstart below.

## ⚠️ Known Limitations & Architectural Constraints

> [!WARNING]
> These constraints apply to the hackathon build.

- **No Offline Support.** The quickstart uses `remote`: each phone talks to its own rgb-lightning-node server over REST (`EXPO_PUBLIC_WALLET_MODE=remote`). The on-device Bare path is available via `wdk` + `bare` with a custom native APK. Neither path works offline: the wallet needs connectivity to the configured LSP/indexer. When the node is unreachable the app keeps the last known balances and blocks new payments.
- **In-app relay notifications only.** An invoice request reaches the recipient while the wallet app is open (3 s poll); there is no push notification or foreground service yet. The relay also uses one shared demo bearer token for every wallet, so it is meant for the demo LAN — production needs per-wallet tokens and sender authentication (see `docs/invoice-relay.md`).
- **USDm is a regtest test asset here.** The quickstart issues its own NIA asset with the `USDM` ticker; it is not Tether USD₮ and carries no real value.
- **Release builds are not production-ready.** The alpha signs release APKs with the debug keystore, ships no update channel, and has no per-device release provisioning path for the LSP token. Use the debug APK on the demo LAN.
- **No wallet backup screen.** In `wdk` mode there is no way to see or restore the recovery phrase, and Android backup is disabled. A lost or wiped phone loses the wallet. Use test networks only.

## 🗺️ Roadmap

Near-term, post-alpha:

1. **Run on a public network, not a LAN.** Deploy `utexo-lsp` and repeat the two-phone flow on UTEXO signet (or another testnet), using the network, indexer, proxy and Biscuit configuration documented in the UTEXO `rgb-lightning-node` and RGB docs. No `lan_proxy`, no `adb reverse`, no `--disable-authentication`.
2. **Move the invoice relay to Nostr, if it proves better.** Evaluate a standard Nostr relay with NIP-17 gift-wrapped direct messages against the current LSP relay for privacy, delivery and offline behaviour; adopt it when it wins, keep the LSP as fallback.
3. **Implement a real USDm ↔ BTC swap.** Use the KaleidoSwap open API/specs as the reference implementation and execute the swap through the LSP instead of the placeholder card.
4. Replace the shared relay token with per-wallet tokens and sender authentication.
5. Add push or a foreground service for invoice requests, so a request does not need the app open.
6. Finish on-device Bare (`wdk`) acceptance on physical phones and keep it as the default runtime.
7. Move the USDm purchase flow from opt-in to the default path after device acceptance.
8. Add a recovery phrase backup and restore screen for `wdk` wallets.
9. Verify the payee in in-person payments and use the direct route instead of the LSP.
10. Expand automated coverage: QVAC runtime lifecycle, device HCE/APDU checks, gateway invoice-mismatch parity.

## 🎯 Vision & Mission

**Vision:** make self-custodial value easy to exchange by anyone — a world where moving your own money is as simple as speaking to a person, and no one needs permission to take part.

**Mission:** put the keys and the intelligence on the user's device, keep a human confirmation on every payment, and make the wallet interface a conversation rather than a form.

## 🧭 Previous Work

### What we have done so far (prior work, declared)

#### 1. Brainstorming, wireframe sketches and visual design (before the hackathon)

The project started with a first brainstorming session on the product vision (a voice-native financial companion, absolute on-device privacy, accessibility as a first-class citizen) followed by hand-drawn wireframe sketches of the single-screen layout and the first logo/typography explorations; the initial design ideas is included in the repository at [metevo-design.pdf](metevo-design.pdf). In the visual direction every state transition is accompanied by haptic feedback and audio read-back so the app is fully usable without looking at the screen. The original layout blueprint:

~~~text
+-------------------------------------------------------+
|  [>] Profile                        [🔊] Audio: ON    | <--- Status Header
+-------------------------------------------------------+
|                                                       |
|                                                       |
|               [ METEVO AUDIO CANVAS ]                 |
|       "Sending ten USDm to Mama for groceries"        | <--- Live Transcript /
|                  [Intent: SEND_USDM]                  |      Intent Card
|               [Accept or decline Button]              |
|                                                       |
+-------------------------------------------------------+
|                   ((  O  ))                           |
|               THE GIANT TACTILE MIC                   |
|              (Tap to Speak / Hold)                    | <--- Central Hardware
|                                                       |      Mimicking Button
+-------------------------------------------------------+
|  [ History ]                  [ Spending Recap ]      | <--- Quick Context Chips
+-------------------------------------------------------+
|                     [ LOGO ]                          | <--- Footer
+-------------------------------------------------------+
~~~

#### 2. First version of the text-processing prompt (before the hackathon)

The first version of the voice/text processing prompt turns natural-language wallet commands into strict JSON: intents SEND_USDM, CHECK_BALANCE, GET_SPENDING_SUMMARY, GET_TRANSACTION_HISTORY and UNKNOWN, with amount, currency, recipient, timeframe and limit plus purpose (the reason for a transfer) and target_layer (RGB_LN, BTC_LN or ONCHAIN). It enforces hard safety rules ambiguous requests fall back to UNKNOWN and the model never executes financial transactions. Its intents map one-to-one onto the intent cards of the app's dynamic frame. 

The full prompt is stored in [initial_prompt.txt](initial_prompt.txt).

#### 3. Initial implementation of the mocked frontend as a wireframe (hackathon foundation phase)

The current repository is the initial implementation of the mocked frontend, ready to be filled with logic: a single screen with the profile link, one compact balances card (USDm and SATS with mocked values), the last three transactions (mocked list), a dynamic intent frame that renders a TODO card for each of the six supported intents (send USDm, send BTC, create USDm invoice, read transactions, read spending overview, read balance) driven by a useIntents hook, the TALK recording button with its audio toggle and the History/Spending quick links. The recording state machine is already functional: one tap starts, the second tap stops, silence auto-stops after a configurable 3-second window through a race-safe single transition, mic metering feeds a minimal visualizer and every finished recording (.m4a/AAC). All environment-dependent values live exclusively in validated .env/.env.local configuration, components are small and modular and there is intentionally no navigation or state-management library.

~~~bash
npm install
npm start          # Metro; scan the QR with Expo Go (SDK 57)
npx tsc --noEmit   # type gate: zero errors
~~~

#### 4. Initial research on STT and TTS models (before the hackathon)

So far, we have evaluated local, on-device options for the voice pipeline, exploring Whisper for speech-to-text and localized text-to-speech for state read-backs, while building out and benchmarking the local intent parser. Using Qwen3-0.6B, we implemented an engine that converts natural language wallet commands into strict, structured JSON (capturing amounts, recipients, payment methods and purposes) backed by validation rules to prevent incorrect or missing data. Through prompt hardening and hyperparameter tuning, we've achieved 80% accuracy on our small test set, while we need to continue iterating over it, as well as studying the broader speech-to-text and text-to-speech options for the full pipeline.

#### 5. Highlights from protocol testing (past months of 2026)

Before and alongside the hackathon we ran protocol tests in two dedicated repositories; the highlights below are the findings that directly shape METEVO's wallet core.

- [wdk-rgb-flow-testing](https://github.com/ABallarini/wdk-rgb-flow-testing) — end-to-end payment flows between an RGB Lightning Node (RLN, driven through its REST API) and Tether's WDK RGB Lightning library acting as an embedded mobile node, automated on regtest and extended to the public UTEXO Signet network: a basic Lightning payment (WDK invoice paid by RLN via REST), an on-chain BTC transfer a complete RGB NIA asset flow.
- [bitcode](https://github.com/faktotum-project/bitcode) — a terminal coding and Bitcoin agent in Node. multi-provider LLMs (OpenAI, Anthropic, Groq, Ollama, LM Studio), MCP, local skills and custom commands, plus a first integration of QVAC local inference (qvac/bitcode-local), its Bitcoin payment tools are testnet-only and always require explicit human approval.
