#!/usr/bin/env bash
# Fails unless Android routes each METEVO HCE AID to its own METEVO service
# as the *DEFAULT* handler. Being registered is not enough: when another app
# also claims a "category: other" AID, Android keeps no default and a tap
# never reaches us.
# Usage: scripts/check-hce-registration.sh [adb-serial]
set -euo pipefail

PACKAGE="app.metevo.wallet"
AIDS=("F04D455445564F01" "F04D455445564F02")
SERVICES=(".localelink.MetevoLocalLinkApduService" ".contactnfc.MetevoContactNfcApduService")
ADB=(adb)
if [[ $# -ge 1 ]]; then
  ADB+=(-s "$1")
fi

nfc_state="$("${ADB[@]}" shell dumpsys nfc)"
failed=0
for index in "${!AIDS[@]}"; do
  aid="${AIDS[$index]}"
  service="${SERVICES[$index]}"
  # The AID cache prints one block per AID, closed by a blank line.
  block="$(awk -v header="\"$aid\" (category: other)" '
    index($0, header) { inside = 1; found = 1; next }
    inside && /^[[:space:]]*$/ { exit }
    inside { print }
    END { if (!found) exit 2 }
  ' <<<"$nfc_state")" || {
    echo "MISSING     $aid is not in the card emulation AID cache"
    failed=1
    continue
  }
  default_line="$(grep -F '*DEFAULT*' <<<"$block" || true)"
  if grep -qF "ComponentInfo{$PACKAGE/$PACKAGE$service}" <<<"$default_line" ||
    grep -qF "ComponentInfo{$PACKAGE/$service}" <<<"$default_line"; then
    echo "OK          $aid routed to $PACKAGE$service"
  else
    echo "NOT DEFAULT $aid has no METEVO default route (another app claims it, or no default)"
    failed=1
  fi
done
exit "$failed"
