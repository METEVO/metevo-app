import { PermissionsAndroid, Platform } from 'react-native';

/** Android 13+ runtime permission for Wi-Fi Direct / Wi-Fi connection APIs. */
const NEARBY_WIFI_DEVICES = 'android.permission.NEARBY_WIFI_DEVICES';

/**
 * Requests the runtime Wi-Fi Direct permission on Android.
 *
 * The receiver and the payer both use Wi-Fi Direct, so this must run on both
 * sides before `startGroup()` or `connectToGroup()`.
 */
export async function ensureLocalLinkPermission(): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }
  const api = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  const permission = (
    api >= 33
      ? NEARBY_WIFI_DEVICES
      : PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
  ) as import('react-native').Permission;
  const already = await PermissionsAndroid.check(permission);
  if (already) {
    return;
  }
  const granted = await PermissionsAndroid.request(permission);
  if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Wi-Fi Direct permission was not granted.');
  }
}
