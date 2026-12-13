#!/usr/bin/env bash
# Biscuit-authenticated start, token provisioning and unlock for the two Mutinynet nodes.
# Keys, tokens and passwords live in ~/metevo-mutinynet/secrets and never enter the repo.
#
# Usage: scripts/mutinynet-node-auth.sh start|push-token|unlock a|b [adb-serial]
set -euo pipefail

MUTINYNET_HOME="${MUTINYNET_HOME:-$HOME/metevo-mutinynet}"
SECRETS_DIR="$MUTINYNET_HOME/secrets"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BINARY="${RLN_BINARY:-$SCRIPT_DIR/../../rln-5f13bfb/target/release/rgb-lightning-node}"
INDEXER_URL="https://esplora.signet.kaleidoswap.com"
PROXY_ENDPOINT="rpcs://proxy.iriswallet.com/0.2/json-rpc"

usage() {
  echo "Usage: $0 start|unlock a|b | $0 push-token a|b <adb-serial>" >&2
  exit 1
}

select_node() {
  case "$1" in
    a) REST_PORT=3001; PEER_PORT=9735 ;;
    b) REST_PORT=3002; PEER_PORT=9736 ;;
    *) usage ;;
  esac
  NODE_NAME="$1"
  DATA_DIR="$MUTINYNET_HOME/node-$1"
}

start_node() {
  exec "$NODE_BINARY" "$DATA_DIR" --network signetcustom \
    --daemon-listening-port "$REST_PORT" --ldk-peer-listening-port "$PEER_PORT" \
    --root-public-key "$(<"$SECRETS_DIR/root-public-$NODE_NAME")"
}

push_token() {
  local adb_serial="$1"
  RLN_NODE_BEARER_TOKEN="$(<"$SECRETS_DIR/token-$NODE_NAME")" ANDROID_SERIAL="$adb_serial" \
    node "$SCRIPT_DIR/push-remote-node-token.cjs"
}

unlock_node() {
  local unlock_body
  unlock_body="$(jq -n --rawfile password "$SECRETS_DIR/password-$NODE_NAME" \
    --arg indexer "$INDEXER_URL" --arg proxy "$PROXY_ENDPOINT" \
    '{password: ($password | rtrimstr("\n")), indexer_url: $indexer, proxy_endpoint: $proxy, announce_addresses: []}')"
  curl --fail-with-body --silent --show-error -X POST "http://127.0.0.1:$REST_PORT/unlock" \
    -H "Authorization: Bearer $(<"$SECRETS_DIR/token-$NODE_NAME")" \
    -H "Content-Type: application/json" --data-binary @- <<<"$unlock_body"
  echo
}

[ $# -ge 2 ] || usage
command_name="$1"
select_node "$2"
case "$command_name" in
  start) start_node ;;
  push-token) [ $# -eq 3 ] || usage; push_token "$3" ;;
  unlock) unlock_node ;;
  *) usage ;;
esac
