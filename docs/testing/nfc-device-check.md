# NFC device acceptance

This repository has no CI: every check below is manual and must be run
before a release that touches NFC.

Run `npm run test:android` once: it compiles and runs the Kotlin unit tests
in `android/app/src/test`, which `assembleRelease` never builds.

Run `npm run test:nfc:device -- SERIAL` on **each** of two unlocked Android
phones after installing the release APK. Each METEVO AID must have its own
METEVO service as the `*DEFAULT*` route; a missing AID, a route owned by
another app or an AID with no default fails the command.
Record the commit SHA, APK checksum, phone model and Android version. Attach
the command output (only the AID routing lines, no contact/session payloads)
to the PR. Unit tests and a successful build do not prove device routing.

On phone A open Contacts → My contact → Show QR code; on B open the scanner.
Tap, confirm import, check the saved contact; repeat B → A. Record both
outcomes. Test only contacts created for this check.

While A shares, background it, then lock it: B must not read contact data.
Return to the share screen: sharing resumes. Close that screen: it must stop.
Repeat with local-link receive: backgrounding or locking invalidates the
session; returning must require starting a new receive session.

Send a four-byte SELECT (`00 A4 00 00`) with an APDU-capable reader: expect
`6D00`, no process crash. Repeat a SELECT whose declared AID length exceeds
the supplied data. These checks need real NFC hardware.

## Current evidence

Two-phone run on 2026-11-29, release APK built from `de30f89`, SHA-256
`0c9b4a53f0c334086f155b664a98920b8a13f7b837e2b01a118edac50389ce8a`, same file on both phones: Xiaomi 17 (Android 16) and Xiaomi 11
(Android 14).

- HCE routing: `scripts/check-hce-registration.sh` reports OK for both AIDs
  on both phones. Each AID has its own METEVO service as `*DEFAULT*`. The
  sanitized `dumpsys nfc` lines are attached to #9.
- Contact over NFC, both directions: Xiaomi 17 → Xiaomi 11 and Xiaomi 11 →
  Xiaomi 17. Each phone logged `nfc:read`, `import:review` and
  `import:saved`.
- Cancel with the Xiaomi 17 as receiver: `import:review`, then
  `import:closed` with no `import:saved`.
- No app crash on either phone.

The background, lock and closed-screen checks were run on 2026-11-17 (APK from
`d039106`, same NFC code) and passed in both directions. They were not
repeated on 2026-11-29.

Not verified: the raw APDU checks (no reader available) and the reader
enable/disable race.
