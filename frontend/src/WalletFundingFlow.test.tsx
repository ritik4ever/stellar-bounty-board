import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import type { Bounty } from './types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
  Toaster: () => null,
}));

vi.mock('./api', () => ({
  createBounty: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
  releaseBounty: vi.fn(),
  refundBounty: vi.fn(),
  releaseBountySigned: vi.fn(),
  refundBountySigned: vi.fn(),
  bulkBountyAction: vi.fn(),
  listBounties: vi.fn(),
  listOpenIssues: vi.fn().mockResolvedValue([]),
  getBounty: vi.fn(),
  exportReleasedPayoutsCsv: vi.fn(),
}));

import * as api from './api';
import App from './App';
import { STELLAR_NETWORK_PASSPHRASE } from './hooks/useFreighter';

const SIGNER_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SIGNER_B = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGKCEL9LGAQLHFLQ2GN7SY';
const CONTRIBUTOR = 'GD5DJQDDBKGAYNEAXU562HYGOOSYAEOO6AS53PZXBOZGCP5M2OPGMZV3';
const ESCROW_ID = 'BNTY-ESCROW-101';

const submittedBounty: Bounty = {
  id: ESCROW_ID,
  repo: 'ritik4ever/stellar-bounty-board',
  issueNumber: 1789,
  title: 'Escrow payout test bounty',
  summary: 'Verify wallet funding flow edge and failure states',
  maintainer: SIGNER_A,
  contributor: CONTRIBUTOR,
  tokenSymbol: 'XLM',
  amount: 250,
  labels: [],
  status: 'submitted',
  escrowStatus: 'submitted',
  onChainEscrowStatus: 'submitted',
  createdAt: 1700000000,
  deadlineAt: 9999999999,
  version: 2,
  events: [],
};

interface FreighterDoubleState {
  connected: boolean;
  publicKey: string;
  network: string;
  networkPassphrase: string;
  signBehavior: 'resolve' | 'reject' | 'deferred';
  signature: string;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installFreighterDouble(initial: Partial<FreighterDoubleState> = {}) {
  const state: FreighterDoubleState = {
    connected: true,
    publicKey: SIGNER_A,
    network: 'TESTNET',
    networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
    signBehavior: 'resolve',
    signature: 'sig-testnet-valid',
    ...initial,
  };

  let deferredSign: ReturnType<typeof createDeferred<{ signature: string }>> | null = null;

  const freighterDouble = {
    isConnected: vi.fn(async () => ({ isConnected: state.connected })),
    getPublicKey: vi.fn(async () => state.publicKey),
    getNetwork: vi.fn(async () => ({
      network: state.network,
      networkPassphrase: state.networkPassphrase,
    })),
    setNetwork: vi.fn(async (network: string, opts?: { networkPassphrase?: string }) => {
      state.network = network;
      if (opts?.networkPassphrase) {
        state.networkPassphrase = opts.networkPassphrase;
      }
    }),
    signMessage: vi.fn(async () => {
      if (state.signBehavior === 'reject') {
        throw { code: 4, message: 'User declined access' };
      }
      if (state.signBehavior === 'deferred') {
        deferredSign = createDeferred<{ signature: string }>();
        return deferredSign.promise;
      }
      return { signature: state.signature };
    }),
  };

  Object.defineProperty(window, 'freighter', {
    configurable: true,
    writable: true,
    value: freighterDouble,
  });

  return {
    state,
    freighterDouble,
    resolveDeferredSign: (signature = state.signature) => deferredSign?.resolve({ signature }),
    rejectDeferredSign: (reason: unknown) => deferredSign?.reject(reason),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.prompt = vi.fn().mockReturnValue('');
  window.alert = vi.fn();
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.listBounties).mockResolvedValue({
    data: [submittedBounty],
    total: 1,
    page: 1,
    pageSize: 10,
    hasMore: false,
  });
});

afterEach(() => {
  delete (window as { freighter?: unknown }).freighter;
});

describe('Wallet funding & payout flow edge and failure states', () => {
  it('blocks signing when the Freighter account changes before signature and recovers on retry', async () => {
    const user = userEvent.setup();
    const { state, freighterDouble } = installFreighterDouble();

    render(<App />);

    await waitFor(() => expect(screen.getByText('Escrow payout test bounty')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Disconnect Freighter' })).toBeInTheDocument()
    );

    // Account switches in Freighter extension before the maintainer clicks Release
    state.publicKey = SIGNER_B;

    await user.click(screen.getByTestId('action-button-release'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Freighter account changed before signing. Please review and try again.'
      )
    );
    expect(freighterDouble.signMessage).not.toHaveBeenCalled();
    expect(api.releaseBountySigned).not.toHaveBeenCalled();
    expect(screen.getByText('Submitted')).toBeInTheDocument();

    // Recovery: UI now reflects SIGNER_B; retrying signs with SIGNER_B and completes release
    vi.mocked(api.listBounties).mockResolvedValue({
      data: [{ ...submittedBounty, status: 'released', escrowStatus: 'released' }],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });
    vi.mocked(api.releaseBountySigned).mockResolvedValue({
      ...submittedBounty,
      status: 'released',
      escrowStatus: 'released',
      releasedTxHash: 'a'.repeat(64),
    });

    await user.click(screen.getByTestId('action-button-release'));

    await waitFor(() => expect(api.releaseBountySigned).toHaveBeenCalledTimes(1));
    expect(freighterDouble.signMessage).toHaveBeenCalledWith(
      expect.any(String),
      { networkPassphrase: STELLAR_NETWORK_PASSPHRASE }
    );
    expect(api.releaseBountySigned).toHaveBeenCalledWith(
      ESCROW_ID,
      expect.objectContaining({
        bountyId: ESCROW_ID,
        maintainer: SIGNER_B,
        action: 'release',
      }),
      'sig-testnet-valid',
      SIGNER_B
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Bounty released — payment sent!'));
    expect(screen.getByText('Released')).toBeInTheDocument();
  });

  it('blocks signing when the Freighter network changes before signature and recovers when switched back', async () => {
    const user = userEvent.setup();
    const { state, freighterDouble } = installFreighterDouble();

    render(<App />);

    await waitFor(() => expect(screen.getByText('Escrow payout test bounty')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Disconnect Freighter' })).toBeInTheDocument()
    );

    // Network switches away from TESTNET before signature
    state.network = 'PUBLIC';
    state.networkPassphrase = 'Public Global Stellar Network ; September 2015';

    await user.click(screen.getByTestId('action-button-release'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Wrong network. Please switch to TESTNET in Freighter.'
      )
    );
    expect(freighterDouble.signMessage).not.toHaveBeenCalled();
    expect(api.releaseBountySigned).not.toHaveBeenCalled();
    expect(screen.getByText('Submitted')).toBeInTheDocument();

    // Recovery: switch back to TESTNET, reconnect wallet state, and retry
    state.network = 'TESTNET';
    state.networkPassphrase = STELLAR_NETWORK_PASSPHRASE;
    await user.click(screen.getByRole('button', { name: 'Disconnect Freighter' }));
    await user.click(screen.getByRole('button', { name: 'Connect Freighter wallet' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Disconnect Freighter' })).toBeInTheDocument()
    );

    vi.mocked(api.listBounties).mockResolvedValue({
      data: [{ ...submittedBounty, status: 'released', escrowStatus: 'released' }],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });
    vi.mocked(api.releaseBountySigned).mockResolvedValue({
      ...submittedBounty,
      status: 'released',
      escrowStatus: 'released',
    });

    await user.click(screen.getByTestId('action-button-release'));

    await waitFor(() => expect(api.releaseBountySigned).toHaveBeenCalledTimes(1));
    expect(freighterDouble.signMessage).toHaveBeenCalledWith(
      expect.stringContaining(ESCROW_ID),
      { networkPassphrase: STELLAR_NETWORK_PASSPHRASE }
    );
    expect(api.releaseBountySigned).toHaveBeenCalledWith(
      ESCROW_ID,
      expect.objectContaining({
        bountyId: ESCROW_ID,
        maintainer: SIGNER_A,
        action: 'release',
      }),
      'sig-testnet-valid',
      SIGNER_A
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Bounty released — payment sent!'));
  });

  it('surfaces user rejection without calling the API and allows clean recovery', async () => {
    const user = userEvent.setup();
    const { state, freighterDouble } = installFreighterDouble({ signBehavior: 'reject' });

    render(<App />);

    await waitFor(() => expect(screen.getByText('Escrow payout test bounty')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Disconnect Freighter' })).toBeInTheDocument()
    );

    await user.click(screen.getByTestId('action-button-refund'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Signing was rejected in Freighter.')
    );
    expect(freighterDouble.signMessage).toHaveBeenCalledTimes(1);
    expect(api.refundBountySigned).not.toHaveBeenCalled();
    expect(screen.getByText('Submitted')).toBeInTheDocument();

    // Recovery: user approves signing on retry
    state.signBehavior = 'resolve';
    state.signature = 'sig-refund-recovered';
    vi.mocked(api.listBounties).mockResolvedValue({
      data: [{ ...submittedBounty, status: 'refunded', escrowStatus: 'refunded' }],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });
    vi.mocked(api.refundBountySigned).mockResolvedValue({
      ...submittedBounty,
      status: 'refunded',
      escrowStatus: 'refunded',
    });

    await user.click(screen.getByTestId('action-button-refund'));

    await waitFor(() => expect(api.refundBountySigned).toHaveBeenCalledTimes(1));
    expect(api.refundBountySigned).toHaveBeenCalledWith(
      ESCROW_ID,
      expect.objectContaining({
        bountyId: ESCROW_ID,
        maintainer: SIGNER_A,
        action: 'refund',
      }),
      'sig-refund-recovered',
      SIGNER_A
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Bounty refunded successfully!'));
    expect(screen.getByText('Refunded')).toBeInTheDocument();
  });

  it('prevents duplicate submission while signing and API submission are in flight', async () => {
    const user = userEvent.setup();
    const { freighterDouble, resolveDeferredSign } = installFreighterDouble({
      signBehavior: 'deferred',
    });

    const deferredApi = createDeferred<Bounty>();
    vi.mocked(api.releaseBountySigned).mockReturnValue(deferredApi.promise);

    render(<App />);

    await waitFor(() => expect(screen.getByText('Escrow payout test bounty')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Disconnect Freighter' })).toBeInTheDocument()
    );

    const releaseButton = screen.getByTestId('action-button-release');
    await user.click(releaseButton);

    await waitFor(() => expect(freighterDouble.signMessage).toHaveBeenCalledTimes(1));
    expect(releaseButton).toBeDisabled();

    // Attempt a duplicate click while Freighter signing is still pending
    await user.click(releaseButton);
    expect(freighterDouble.signMessage).toHaveBeenCalledTimes(1);
    expect(api.releaseBountySigned).not.toHaveBeenCalled();

    // Complete Freighter signing; API request is now in flight
    resolveDeferredSign('sig-single-submit');

    await waitFor(() => expect(api.releaseBountySigned).toHaveBeenCalledTimes(1));
    expect(api.releaseBountySigned).toHaveBeenCalledWith(
      ESCROW_ID,
      expect.objectContaining({
        bountyId: ESCROW_ID,
        maintainer: SIGNER_A,
        action: 'release',
      }),
      'sig-single-submit',
      SIGNER_A
    );
    expect(releaseButton).toBeDisabled();

    // Attempt another duplicate click while API submission is in flight
    await user.click(releaseButton);
    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);

    // Finalize API submission and verify settled transaction state
    vi.mocked(api.listBounties).mockResolvedValue({
      data: [{ ...submittedBounty, status: 'released', escrowStatus: 'released' }],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });
    deferredApi.resolve({
      ...submittedBounty,
      status: 'released',
      escrowStatus: 'released',
      releasedTxHash: 'b'.repeat(64),
    });

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Bounty released — payment sent!'));
    expect(screen.getByText('Released')).toBeInTheDocument();
  });
});
