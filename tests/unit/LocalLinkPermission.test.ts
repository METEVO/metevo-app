const mockCheck = jest.fn();
const mockRequest = jest.fn();

jest.mock('react-native', () => ({
  Platform: { OS: 'android', Version: 33 },
  PermissionsAndroid: {
    PERMISSIONS: { ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION' },
    RESULTS: { GRANTED: 'granted', DENIED: 'denied' },
    check: (...args: unknown[]) => mockCheck(...args),
    request: (...args: unknown[]) => mockRequest(...args),
  },
}));

import { PermissionsAndroid, Platform } from 'react-native';
import { ensureLocalLinkPermission } from '../../src/services/localelink/permissions';

const platform = Platform as unknown as { OS: string; Version: number | string };

beforeEach(() => {
  jest.clearAllMocks();
  platform.OS = 'android';
  platform.Version = 33;
  mockCheck.mockResolvedValue(true);
  mockRequest.mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
});

test('Android 13+ uses NEARBY_WIFI_DEVICES and skips the prompt when granted', async () => {
  await ensureLocalLinkPermission();

  expect(mockCheck).toHaveBeenCalledWith('android.permission.NEARBY_WIFI_DEVICES');
  expect(mockRequest).not.toHaveBeenCalled();
});

test('Android 13+ requests NEARBY_WIFI_DEVICES and accepts a grant', async () => {
  mockCheck.mockResolvedValue(false);

  await ensureLocalLinkPermission();

  expect(mockRequest).toHaveBeenCalledWith('android.permission.NEARBY_WIFI_DEVICES');
});

test('Android 13+ rejects when the runtime permission is denied', async () => {
  mockCheck.mockResolvedValue(false);
  mockRequest.mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);

  await expect(ensureLocalLinkPermission()).rejects.toThrow(
    'Wi-Fi Direct permission was not granted.',
  );
});

test('Android 12 and below uses ACCESS_FINE_LOCATION', async () => {
  platform.Version = 32;
  mockCheck.mockResolvedValue(false);

  await ensureLocalLinkPermission();

  expect(mockRequest).toHaveBeenCalledWith(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
  );
});

test('non-Android platforms skip the permission request', async () => {
  platform.OS = 'ios';

  await ensureLocalLinkPermission();

  expect(mockCheck).not.toHaveBeenCalled();
  expect(mockRequest).not.toHaveBeenCalled();
});
