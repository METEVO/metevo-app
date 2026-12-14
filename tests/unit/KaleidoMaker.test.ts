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

  test('shows the node minimum on the quote but validates the net swapstring', async () => {
    let call = 0;
    const calls: RequestInit[] = [];
    const fetchImpl = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      call += 1;
      if (call === 1) {
        return response({
          rfq_id: 'rfq-1',
          from_asset: { asset_id: 'BTC', amount: 4_000_000, layer: 'BTC_LN' },
          to_asset: { asset_id: ASSET, amount: 100, layer: 'RGB_LN' },
          expires_at: Math.floor(Date.now() / 1000) + 60,
        });
      }
      return response({ swapstring: `1000000/btc/100/${ASSET}/1/${HASH}`, payment_hash: HASH });
    });
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    const quote = await client.quote(ASSET, 1_000);
    expect(quote).toMatchObject({ sats: 1_000, paySats: 4_000 });
    await client.init(quote);
    const initBody = JSON.parse(String(calls[1]?.body));
    expect(initBody.from_amount).toBe(4_000_000);
  });

  test('rejects a swapstring that does not match the quote', async () => {
    const fetchImpl = jest.fn(async () => response({
      swapstring: `1000/btc/99/${ASSET}/1/${HASH}`,
      payment_hash: HASH,
    }));
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    await expect(
      client.init({ rfqId: 'r', assetId: ASSET, sats: 1, paySats: 1, assetAmount: 100, feeAssetAmount: null, expiresAt: Date.now() + 60_000 }),
    ).rejects.toThrow(/swapstring/);
  });

  test('rejects a quote with excessive node HTLC overhead', async () => {
    const fetchImpl = jest.fn(async () => response({
      rfq_id: 'rfq-hi',
      from_asset: { asset_id: 'BTC', amount: 50_000_000, layer: 'BTC_LN' },
      to_asset: { asset_id: ASSET, amount: 100, layer: 'RGB_LN' },
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }));
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    await expect(client.quote(ASSET, 1_000)).rejects.toThrow(/different swap terms/);
  });

  test('rejects an init response with a malformed payment hash', async () => {
    const fetchImpl = jest.fn(async () => response({
      swapstring: `1000000/btc/100/${ASSET}/1/not-a-hash`,
      payment_hash: 'not-a-hash',
    }));
    const client = createKaleidoMakerClient({ baseUrl: 'http://maker', fetchImpl });
    await expect(
      client.init({ rfqId: 'r', assetId: ASSET, sats: 1_000, paySats: 1_000, assetAmount: 100, feeAssetAmount: null, expiresAt: Date.now() + 60_000 }),
    ).rejects.toThrow(/unexpected response shape/);
  });
});
