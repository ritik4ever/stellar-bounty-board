import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => 'application/json' },
  };
}

const payload = {
  maintainer: 'GMAINTAINER',
  transactionHash: 'b'.repeat(64),
  action: 'release' as const,
  bountyId: 'BNT-0001',
  timestamp: 1_700_000_000,
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('signed maintainer API calls', () => {
  it('sends Idempotency-Key and surfaces 5xx as ApiRequestError without automatic retry', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(503, {
          error: 'Service unavailable',
          code: 'OUTCOME_UNKNOWN',
          requestId: 'req-503',
        })
      );
    vi.stubGlobal('fetch', mockFetch);

    const { releaseBountySigned, ApiRequestError } = await import('./api');

    await expect(
      releaseBountySigned('BNT-0001', payload, 'sig-1', 'pub-1', 'idem-release-1')
    ).rejects.toMatchObject({
      name: 'ApiRequestError',
      message: 'Service unavailable',
      status: 503,
      code: 'OUTCOME_UNKNOWN',
      requestId: 'req-503',
    });
    await expect(
      releaseBountySigned('BNT-0001', payload, 'sig-1', 'pub-1', 'idem-release-1')
    ).rejects.toBeInstanceOf(ApiRequestError);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const headers = mockFetch.mock.calls[0][1].headers;
    expect(headers['Idempotency-Key']).toBe('idem-release-1');
    expect(headers['x-stellar-signature']).toBe('sig-1');
    expect(headers['x-stellar-public-key']).toBe('pub-1');
  });

  it('sends Idempotency-Key for signed refunds and preserves 4xx status metadata', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(409, { error: 'Current bounty version is 4.', requestId: 'req-409' })
      );
    vi.stubGlobal('fetch', mockFetch);

    const { refundBountySigned } = await import('./api');

    await expect(
      refundBountySigned(
        'BNT-0001',
        { ...payload, action: 'refund' },
        'sig-2',
        'pub-2',
        'idem-refund-1'
      )
    ).rejects.toMatchObject({
      status: 409,
      message: 'Current bounty version is 4.',
      requestId: 'req-409',
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1].headers['Idempotency-Key']).toBe('idem-refund-1');
  });

  it('omits Idempotency-Key when no key is supplied', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: {
          id: 'BNT-0001',
          status: 'released',
        },
      })
    );
    vi.stubGlobal('fetch', mockFetch);

    const { releaseBountySigned } = await import('./api');

    await releaseBountySigned('BNT-0001', payload, 'sig-1', 'pub-1');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('Idempotency-Key');
  });
});
