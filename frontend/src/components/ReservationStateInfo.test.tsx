import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ReservationStateInfo from './ReservationStateInfo';
import type { Bounty } from '../types';

const CONTRIBUTOR_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const baseBounty: Bounty = {
  id: 'BNTY-326',
  repo: 'stellar/bounty-board',
  issueNumber: 326,
  title: 'Concurrent reservation state display',
  summary: 'Display owner, version, and reservation status beside reserve action',
  maintainer: 'GMAINTAINERADDRESS00000000000000000000000000000000000000',
  tokenSymbol: 'XLM',
  amount: 250,
  labels: [],
  status: 'open',
  createdAt: 1700000000,
  deadlineAt: 1700086400,
  version: 1,
  events: [],
};

describe('ReservationStateInfo', () => {
  it('displays open reservation status, unassigned owner, current version, and accepted values before acting', () => {
    render(<ReservationStateInfo bounty={baseBounty} />);

    expect(screen.getByTestId('reservation-status')).toHaveTextContent('Reservation status: Open');
    expect(screen.getByTestId('reservation-owner')).toHaveTextContent('Owner: Unassigned');
    expect(screen.getByTestId('reservation-version')).toHaveTextContent('Version: v1');
    expect(screen.getByTestId('reservation-accepted-values')).toHaveTextContent(
      /valid Stellar address \(G\.\.\., 56 chars\) with expectedVersion v1/i
    );
    expect(screen.getByTestId('reservation-accepted-values')).toHaveTextContent(
      /two contributors reserve simultaneously/i
    );
  });

  it('displays reserved owner, updated version, and conflict state after first contributor reserves', () => {
    const reservedBounty: Bounty = {
      ...baseBounty,
      status: 'reserved',
      contributor: CONTRIBUTOR_A,
      version: 2,
      reservedAt: 1700001000,
    };

    render(<ReservationStateInfo bounty={reservedBounty} />);

    expect(screen.getByTestId('reservation-status')).toHaveTextContent(
      'Reservation status: Reserved'
    );
    expect(screen.getByTestId('reservation-owner')).toHaveTextContent(`Owner: ${CONTRIBUTOR_A}`);
    expect(screen.getByTestId('reservation-version')).toHaveTextContent('Version: v2');
    expect(screen.getByTestId('reservation-accepted-values')).toHaveTextContent(
      /second contributor cannot reserve this bounty/i
    );
  });

  it('truncates long owner addresses in compact card mode while preserving full address in title', () => {
    const reservedBounty: Bounty = {
      ...baseBounty,
      status: 'reserved',
      contributor: CONTRIBUTOR_A,
      version: 2,
    };

    render(<ReservationStateInfo bounty={reservedBounty} compact />);

    const ownerEl = screen.getByTestId('reservation-owner');
    expect(ownerEl).toHaveTextContent('Owner: GAAAAA...AWHF');
    expect(ownerEl).toHaveAttribute('title', CONTRIBUTOR_A);
  });

  it('does not render for non-reservation lifecycle statuses', () => {
    const releasedBounty: Bounty = {
      ...baseBounty,
      status: 'released',
      contributor: CONTRIBUTOR_A,
      version: 4,
    };

    const { container } = render(<ReservationStateInfo bounty={releasedBounty} />);
    expect(container).toBeEmptyDOMElement();
  });
});
