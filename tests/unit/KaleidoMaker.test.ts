import { createKaleidoMakerClient, isValidSwapString } from '../../src/services/swap/kaleidoMaker';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ASSET = 'rgb:asset';
const HASH = 'a'.repeat(64);

describe('Kaleido maker client', () => {
  test.each([
    [`1000/btc/100/rgb:asset/1/${HASH}`, true],
    [`1000/BTC/100/rgb:asset/1/${HASH}`, true],
    [`999/btc/100/rgb:asset/1/${HASH}`, false],
    [`1000/btc/99/rgb:asset/1/${HASH}`, false],
    [`1000/btc/100/rgb:other/1/${HASH}`, false],
    [`1000/btc/100/rgb:asset/1/${'b'.repeat(64)}`, false],
    ['bad', false],
  ])('validates swapstring %s', (swapstring, expected) => {
    expect(isValidSwapString(swapstring, 1000, 100, ASSET, HASH)).toBe(expected);
  });

  test('quotes exact terms and rejects changed terms', async () => {
    const fetchImpl = jest.fn(async () => response({
      rfq_id: 'rfq-1',
      from_asset: { asset_id: 'BTC', amount: 1_000_000, layer: 'BTC_LN' },
      to_asset: { asset_id: ASSET, amount: 100, layer: 'RGB_LN' },
      fee: { final_fee: 0 },
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }));
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    await expect(client.quote(ASSET, 1_000)).resolves.toMatchObject({
      rfqId: 'rfq-1', assetId: ASSET, sats: 1_000, assetAmount: 100,
    });

    const bad = createKaleidoMakerClient({
      baseUrl: 'http://maker',
      fetchImpl: async () => response({
        rfq_id: 'rfq-1',
        from_asset: { asset_id: 'BTC', amount: 1_000_000 },
        to_asset: { asset_id: 'rgb:other', amount: 100 },
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
    });
    await expect(bad.quote(ASSET, 1_000)).rejects.toThrow(/different swap terms/);
  });

  test('rejects a swapstring that does not match the quote', async () => {
    const fetchImpl = jest.fn(async () => response({
      swapstring: `1000/btc/99/${ASSET}/1/${HASH}`,
      payment_hash: HASH,
    }));
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    await expect(
      client.init({ rfqId: 'r', assetId: ASSET, sats: 1, assetAmount: 100, feeAssetAmount: null, expiresAt: Date.now() + 60_000 }),
    ).rejects.toThrow(/swapstring/);
  });
});
