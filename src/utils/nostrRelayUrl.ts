/**
 * Relay URLs are untrusted where they come from contact links. Keep one rule
 * for env config and contacts: TLS everywhere, cleartext only to this device
 * (the adb-reverse development relay).
 */
const WSS_URL_PATTERN = /^wss:\/\/[a-z0-9.\-]+(:[0-9]{1,5})?(\/\S*)?$/i;
const LOCAL_WS_URL_PATTERN = /^ws:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(\/\S*)?$/i;

export function isAllowedNostrRelayUrl(url: string): boolean {
  return WSS_URL_PATTERN.test(url) || LOCAL_WS_URL_PATTERN.test(url);
}
