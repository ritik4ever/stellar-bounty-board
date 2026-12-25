import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bounty } from '../types';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    getBounty: vi.fn(),
    releaseBountySigned: vi.fn(),
    refundBountySigned: vi.fn(),
  };
});

import { useMaintainerActionRecovery } from './useMaintainerActionRecovery';

const MAINTAINER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const TX_HASH = 'e'.repeat(64);

const submittedBounty: Bounty = {
  id: 'BNT-1806',
  repo: 'ritik4ever/stellar-bounty-board',
  issueNumber: 1806,
  title: 'Released bounty',
  summary: 'Maintainer review fixture.',
  maintainer: MAINTAINER,
  contributor: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  tokenSymbol: 'XLM',
  amount: 100,
  labels: [],
  status: 'submitted',
  createdAt: 1_700_000_000,
  deadlineAt: 1_800_000_000,
  submittedAt: 1_700_000_100,
  submissionUrl: 'https://github.com/ritik4ever/stellar-bounty-board/pull/1806',
  version: 3,
  events: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<Parameters<typeof useMaintainerActionRecovery>[0]> = {}) {
  const freighter = {
    isConnected: true,
    publicKey: MAINTAINER,
    isOnCorrectNetwork: true,
    signPayload: vi.fn().mockResolvedValue({ signature: 'sig-1', publicKey: MAINTAINER }),
  };
  const refresh = vi.fn().mockResolvedValue(undefined);
  const notify = {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  };
  let nowMs = 1_700_000_000_000;
  const fetchBounty = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

  const { result, rerender } = renderHook(() =>
    useMaintainerActionRecovery({
      freighter,
      refresh,
      notify,
      now: () => nowMs,
      fetchBounty,
      ...overrides,
    })
  );

  return {
    result,
    rerender,
    freighter,
    refresh,
    notify,
    fetchBounty,
    setNow: (value: number) => {
      nowMs = value;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'prompt').mockReturnValue(TX_HASH);
});

describe('useMaintainerActionRecovery', () => {
  it('keeps entered release data after an unknown signed result', async () => {
    vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, notify, refresh, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });

    expect(window.prompt).toHaveBeenCalledTimes(1);
    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toMatchObject({
      action: 'release',
      bountyId: submittedBounty.id,
      transactionHash: TX_HASH,
      signature: 'sig-1',
      publicKey: MAINTAINER,
      message: 'Failed to fetch',
      payload: {
        maintainer: MAINTAINER,
        transactionHash: TX_HASH,
        action: 'release',
        bountyId: submittedBounty.id,
        timestamp: 1_700_000_000,
      },
    });
    expect(result.current.pending?.idempotencyKey).toMatch(/^maintainer-release-/);
    expect(result.current.pendingError).toBe('Failed to fetch');
    expect(notify.error).toHaveBeenCalledWith('Failed to fetch');
    expect(fetchBounty).toHaveBeenCalledWith(submittedBounty.id);
    expect(refresh).toHaveBeenCalled();
  });

  it('retries with the preserved entry, same idempotency key, and a fresh signature', async () => {
    vi.mocked(api.releaseBountySigned)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ...submittedBounty, status: 'released', version: 4 });
    const { result, freighter, notify, refresh, fetchBounty, setNow } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });

    const idempotencyKey = result.current.pending!.idempotencyKey;
    const firstPayload = vi.mocked(api.releaseBountySigned).mock.calls[0][1];

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'submitted' });
    freighter.signPayload.mockResolvedValueOnce({ signature: 'sig-2', publicKey: MAINTAINER });
    refresh.mockClear();
    notify.error.mockClear();
    setNow(1_700_000_000_500);

    await act(async () => {
      await result.current.retryPending();
    });

    expect(window.prompt).toHaveBeenCalledTimes(1);
    expect(freighter.signPayload).toHaveBeenCalledTimes(2);
    const retrySignedPayload = freighter.signPayload.mock.calls[1][0];
    expect(retrySignedPayload).toMatchObject({
      maintainer: MAINTAINER,
      transactionHash: TX_HASH,
      action: 'release',
      bountyId: submittedBounty.id,
      timestamp: 1_700_000_001,
    });

    const [firstCall, secondCall] = vi.mocked(api.releaseBountySigned).mock.calls;
    expect(firstCall[1]).toEqual(firstPayload);
    expect(secondCall[1]).toEqual({
      maintainer: MAINTAINER,
      transactionHash: TX_HASH,
      action: 'release',
      bountyId: submittedBounty.id,
      timestamp: 1_700_000_001,
    });
    expect(secondCall[2]).toBe('sig-2');
    expect(secondCall[4]).toBe(idempotencyKey);
    expect(firstCall[4]).toBe(idempotencyKey);
    expect(result.current.pending).toBeNull();
    expect(result.current.pendingError).toBeNull();
    expect(refresh).toHaveBeenCalled();
    expect(notify.success).toHaveBeenCalledWith('Bounty released — payment sent!');
  });

  it('does not send a duplicate release when the retry status check shows it was already released', async () => {
    vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, freighter, notify, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });

    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'released', version: 4 });

    await act(async () => {
      await result.current.retryPending();
    });

    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    expect(freighter.signPayload).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBeNull();
    expect(notify.success).toHaveBeenCalledWith(
      'Bounty is already released — no duplicate payout was sent.'
    );
  });

  it('reconciles through Check status without sending another transaction', async () => {
    vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, notify, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'released', version: 4 });

    await act(async () => {
      await result.current.checkPendingStatus();
    });

    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBeNull();
    expect(notify.success).toHaveBeenCalledWith(
      'Bounty is already released — no duplicate payout was sent.'
    );
  });

  it('reports a still-pending status and preserves recovery entry until dismissed', async () => {
    vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, notify, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });
    const pendingBefore = result.current.pending;

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'submitted' });

    await act(async () => {
      await result.current.checkPendingStatus();
    });

    expect(result.current.pending).toEqual(pendingBefore);
    expect(notify.info).toHaveBeenCalledWith(
      'Bounty is still submitted. Retry the release or dismiss to start a fresh attempt.'
    );

    act(() => {
      result.current.dismissPending();
    });
    expect(result.current.pending).toBeNull();
    expect(result.current.pendingError).toBeNull();
  });

  it('preserves the recovery entry if the wallet is disconnected before retry', async () => {
    vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, freighter, notify, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });
    const pendingBefore = result.current.pending;

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'submitted' });
    freighter.isConnected = false;

    await act(async () => {
      await result.current.retryPending();
    });

    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toMatchObject({
      bountyId: submittedBounty.id,
      transactionHash: TX_HASH,
      idempotencyKey: pendingBefore?.idempotencyKey,
    });
    expect(notify.error).toHaveBeenCalledWith(
      'Reconnect your Freighter wallet to retry the release. Your transaction hash is still preserved.'
    );
  });

  it('supports unknown refund results through the same recovery path', async () => {
    vi.mocked(api.refundBountySigned)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ...submittedBounty, status: 'refunded', version: 4 });
    const { result, fetchBounty } = setup();

    await act(async () => {
      await result.current.runAction(submittedBounty, 'refund');
    });
    expect(result.current.pending?.action).toBe('refund');
    expect(result.current.pending?.transactionHash).toBe(TX_HASH);
    const key = result.current.pending!.idempotencyKey;

    fetchBounty.mockResolvedValue({ ...submittedBounty, status: 'submitted' });
    await act(async () => {
      await result.current.retryPending();
    });

    expect(api.refundBountySigned).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.refundBountySigned).mock.calls[1][1]).toMatchObject({
      action: 'refund',
      transactionHash: TX_HASH,
      bountyId: submittedBounty.id,
    });
    expect(vi.mocked(api.refundBountySigned).mock.calls[1][4]).toBe(key);
    expect(result.current.pending).toBeNull();
  });

  it('shows the original validation error when the wallet is not connected', async () => {
    const { result, freighter, notify } = setup();
    freighter.isConnected = false;

    await act(async () => {
      await result.current.runAction(submittedBounty, 'release');
    });

    expect(notify.error).toHaveBeenCalledWith(
      'Please connect your Freighter wallet first to sign the release action.'
    );
    expect(window.prompt).not.toHaveBeenCalled();
    expect(api.releaseBountySigned).not.toHaveBeenCalled();
    expect(result.current.pending).toBeNull();
  });
});
