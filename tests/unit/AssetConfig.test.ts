import {
  AssetConfig,
  AssetEnv,
  baseUnitsToWhole,
  formatAssetAmount,
  resolveAssetConfig,
  wholeToBaseUnits,
} from '../../src/config/asset';
import {
  describeInvoiceMismatch,
  requireExpectedAssetId,
} from '../../src/services/metevo/paymentGuard';
import { lowBalanceWarning } from '../../src/services/metevo/paymentMessages';
import {
  formatUsdmBalance,
  parseAmountBaseUnits,
  usdmBaseUnitsToUsd,
} from '../../src/utils/balanceFormat';

const REGTEST_ENV: AssetEnv = {
  EXPO_PUBLIC_ASSET_TICKER: undefined,
  EXPO_PUBLIC_RLN_USDM_TICKER: 'USDM',
  EXPO_PUBLIC_ASSET_ID: undefined,
  EXPO_PUBLIC_RLN_USDM_ASSET_ID: undefined,
  EXPO_PUBLIC_ASSET_PRECISION: 8,
  EXPO_PUBLIC_WALLET_NETWORK: 'regtest',
};

const MUTINYNET_ENV: AssetEnv = {
  ...REGTEST_ENV,
  EXPO_PUBLIC_ASSET_TICKER: 'USDT',
  EXPO_PUBLIC_ASSET_ID: 'rgb:usdt-test',
  EXPO_PUBLIC_ASSET_PRECISION: 6,
  EXPO_PUBLIC_WALLET_NETWORK: 'signet',
};

const USDM: AssetConfig = resolveAssetConfig(REGTEST_ENV);
const USDT: AssetConfig = resolveAssetConfig(MUTINYNET_ENV);

describe('resolveAssetConfig', () => {
  test('the defaults keep the regtest USDm asset', () => {
    expect(USDM).toEqual({
      ticker: 'USDM',
      assetId: null,
      precision: 8,
      displayLabel: 'USDm',
      spokenName: 'USDm',
      baseUnitsPerWhole: 100_000_000,
    });
  });

  test('test USDT is labelled as a test asset and spoken as USDT', () => {
    expect(USDT).toEqual({
      ticker: 'USDT',
      assetId: 'rgb:usdt-test',
      precision: 6,
      displayLabel: 'USDT (test)',
      spokenName: 'USDT',
      baseUnitsPerWhole: 1_000_000,
    });
    for (const network of ['regtest', 'testnet', 'signet'] as const) {
      const labels = resolveAssetConfig({ ...MUTINYNET_ENV, EXPO_PUBLIC_WALLET_NETWORK: network });
      expect(labels.displayLabel).toBe('USDT (test)');
      expect(labels.displayLabel).not.toMatch(/USDm|Tether|USD₮/);
    }
  });

  test('the generic keys fall back to the legacy USDm keys', () => {
    const legacy = resolveAssetConfig({
      ...REGTEST_ENV,
      EXPO_PUBLIC_RLN_USDM_TICKER: 'usdm',
      EXPO_PUBLIC_RLN_USDM_ASSET_ID: 'rgb:usdm-pinned',
    });
    expect(legacy.assetId).toBe('rgb:usdm-pinned');
    expect(legacy.displayLabel).toBe('USDm');
    const generic = resolveAssetConfig({
      ...REGTEST_ENV,
      EXPO_PUBLIC_ASSET_ID: 'rgb:generic',
      EXPO_PUBLIC_RLN_USDM_ASSET_ID: 'rgb:generic',
    });
    expect(generic.assetId).toBe('rgb:generic');
  });

  test('any other ticker is shown and spoken as configured', () => {
    const other = resolveAssetConfig({ ...REGTEST_ENV, EXPO_PUBLIC_ASSET_TICKER: 'EURX' });
    expect(other.displayLabel).toBe('EURX');
    expect(other.spokenName).toBe('EURX');
  });

  test('refuses a precision outside 0..8', () => {
    expect(() => resolveAssetConfig({ ...REGTEST_ENV, EXPO_PUBLIC_ASSET_PRECISION: 9 })).toThrow('precision');
    expect(() => resolveAssetConfig({ ...REGTEST_ENV, EXPO_PUBLIC_ASSET_PRECISION: 2.5 })).toThrow('precision');
  });
});

describe('base-unit conversion', () => {
  test.each([
    [USDM, 20, 2_000_000_000],
    [USDM, 0.29, 29_000_000],
    [USDT, 20, 20_000_000],
    [USDT, 0.29, 290_000],
    [USDT, 1_000_000, 1_000_000_000_000],
  ])('%#: whole amounts become integer base units', (asset, whole, baseUnits) => {
    expect(wholeToBaseUnits(whole, asset)).toBe(baseUnits);
    expect(Number.isSafeInteger(wholeToBaseUnits(whole, asset))).toBe(true);
    expect(baseUnitsToWhole(baseUnits, asset)).toBe(whole);
  });

  test('amounts are formatted with the asset label', () => {
    expect(formatAssetAmount(5, USDM)).toBe('5.00 USDm');
    expect(formatAssetAmount(5, USDT)).toBe('5.00 USDT (test)');
    expect(formatUsdmBalance(12_050_000_000, USDM)).toBe('120.50 USDm');
    expect(formatUsdmBalance(120_500_000, USDT)).toBe('120.50 USDT (test)');
    expect(formatUsdmBalance(null, USDT)).toBe('— USDT (test)');
    expect(usdmBaseUnitsToUsd(120_500_000, USDT)).toBe(120.5);
  });

  test('typed amounts accept at most the asset precision in decimals', () => {
    expect(parseAmountBaseUnits('20', USDM)).toBe(2_000_000_000);
    expect(parseAmountBaseUnits('20,5', USDM)).toBe(2_050_000_000);
    expect(parseAmountBaseUnits('0.00000001', USDM)).toBe(1);
    expect(parseAmountBaseUnits('20', USDT)).toBe(20_000_000);
    expect(parseAmountBaseUnits('20.123456', USDT)).toBe(20_123_456);
    expect(parseAmountBaseUnits('0.0000001', USDT)).toBeNull();
    expect(parseAmountBaseUnits('1e3', USDT)).toBeNull();
    expect(parseAmountBaseUnits('0', USDT)).toBeNull();
  });

  test('the low balance warning reads the balance with the asset precision', () => {
    expect(lowBalanceWarning(20, 12_500_000, USDT)).toBe(
      'Your balance is 12.50 USDT (test), less than this payment. It may fail.',
    );
    expect(lowBalanceWarning(20, 20_000_000, USDT)).toBeNull();
    expect(lowBalanceWarning(20, 12.5 * 10 ** 8, USDM)).toContain('12.50 USDm');
  });
});

describe('invoice checks with the configured precision', () => {
  const payee = `02${'ab'.repeat(32)}`;

  test.each([
    [USDM, 'rgb:usdm', 2_000_000_000],
    [USDT, 'rgb:usdt-test', 20_000_000],
  ])('%#: a 20-unit review matches only an invoice in the same base units', (asset, assetId, baseUnits) => {
    const reviewed = { payeePubkey: payee, assetAmountBaseUnits: wholeToBaseUnits(20, asset) };
    const decoded = { payeePubkey: payee, assetId, assetAmount: baseUnits };
    expect(describeInvoiceMismatch(decoded, reviewed, assetId)).toBeNull();
    const otherPrecision = asset === USDT ? 2_000_000_000 : 20_000_000;
    expect(
      describeInvoiceMismatch({ ...decoded, assetAmount: otherPrecision }, reviewed, assetId),
    ).toBe('amount');
    expect(describeInvoiceMismatch({ ...decoded, assetId: 'rgb:other' }, reviewed, assetId)).toBe('asset');
  });

  test('an unresolved asset id fails closed', () => {
    expect(() => requireExpectedAssetId(USDM.assetId)).toThrow('nothing was submitted');
    expect(requireExpectedAssetId(USDT.assetId!)).toBe('rgb:usdt-test');
  });
});
