import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bounty } from "./types";

vi.mock("./api", () => ({
  disputeBounty: vi.fn(),
  resolveDisputeBounty: vi.fn(),
}));

import { disputeBounty, resolveDisputeBounty } from "./api";
import DisputePanel from "./DisputePanel";

const ARBITER = "GA" + "A".repeat(54);
const WRONG_ARBITER = "GB" + "B".repeat(54);
const CONTRIBUTOR = "GC" + "C".repeat(54);
const MAINTAINER = "GD" + "D".repeat(54);
const TX_HASH = "a".repeat(64);

function makeBounty(overrides: Partial<Bounty> = {}): Bounty {
  return {
    id: "BNTY-900",
    repo: "ritik4ever/stellar-bounty-board",
    issueNumber: 1814,
    title: "Dispute boundary bounty",
    summary: "Dispute panel edge test bounty.",
    maintainer: MAINTAINER,
    contributor: CONTRIBUTOR,
    tokenSymbol: "XLM",
    amount: 120,
    labels: [],
    status: "disputed",
    createdAt: 1_700_000_000,
    deadlineAt: 9_999_999_999,
    disputedAt: 1_700_000_100,
    disputeReason: "Deliverable mismatch.",
    version: 3,
    events: [],
    ...overrides,
  };
}

function fillArbiter(value: string) {
  const input = screen.getByTestId("arbiter-address-input");
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("DisputePanel boundary behavior", () => {
  it("allows raising a dispute at the exact deadline boundary", async () => {
    vi.useFakeTimers();
    const deadlineAt = 1_800_000_000;
    vi.setSystemTime(deadlineAt * 1000);
    vi.mocked(disputeBounty).mockResolvedValue(makeBounty({ status: "disputed" }));

    render(
      <DisputePanel
        bounty={makeBounty({ status: "submitted", deadlineAt, disputedAt: undefined })}
      />
    );

    const raiseButton = screen.getByTestId("raise-dispute-btn");
    expect(raiseButton).toBeEnabled();
    fireEvent.click(raiseButton);
    fireEvent.change(screen.getByTestId("dispute-reason-input"), {
      target: { value: "  Missing acceptance tests  " },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("submit-dispute-btn"));
    });

    expect(disputeBounty).toHaveBeenCalledWith(
      "BNTY-900",
      CONTRIBUTOR,
      "Missing acceptance tests"
    );
  });

  it("blocks raising a dispute just past the deadline boundary", () => {
    vi.useFakeTimers();
    const deadlineAt = 1_800_000_000;
    vi.setSystemTime((deadlineAt + 1) * 1000);

    render(
      <DisputePanel
        bounty={makeBounty({ status: "submitted", deadlineAt, disputedAt: undefined })}
      />
    );

    expect(screen.getByTestId("raise-dispute-btn")).toBeDisabled();
    expect(screen.getByText(/expired/i)).toBeInTheDocument();
  });
});

describe("DisputePanel arbiter resolution", () => {
  it("rejects an unauthorized arbiter before calling the API", async () => {
    const user = userEvent.setup();
    render(<DisputePanel bounty={makeBounty()} configuredArbiterAddress={ARBITER} />);

    const input = screen.getByTestId("arbiter-address-input");
    await user.clear(input);
    await user.type(input, WRONG_ARBITER);
    await user.click(screen.getByTestId("resolve-release-btn"));

    expect(await screen.findByTestId("dispute-error-alert")).toHaveTextContent(
      /Only the configured arbiter/i
    );
    expect(resolveDisputeBounty).not.toHaveBeenCalled();
  });

  it("submits an authorized release decision to the contributor escrow destination", async () => {
    const user = userEvent.setup();
    const onBountyUpdated = vi.fn();
    vi.mocked(resolveDisputeBounty).mockResolvedValue(
      makeBounty({ status: "released", releasedTxHash: TX_HASH })
    );

    render(
      <DisputePanel
        bounty={makeBounty()}
        configuredArbiterAddress={ARBITER}
        onBountyUpdated={onBountyUpdated}
      />
    );

    await user.type(screen.getByTestId("tx-hash-input"), TX_HASH);
    await user.click(screen.getByTestId("resolve-release-btn"));

    await waitFor(() =>
      expect(resolveDisputeBounty).toHaveBeenCalledWith(
        "BNTY-900",
        ARBITER,
        true,
        TX_HASH,
        { idempotencyKey: expect.any(String) }
      )
    );
    expect(await screen.findByTestId("dispute-success-alert")).toHaveTextContent(
      /released to contributor/i
    );
    expect(onBountyUpdated).toHaveBeenCalledTimes(1);
  });

  it("submits a refund decision back to the maintainer escrow destination", async () => {
    const user = userEvent.setup();
    vi.mocked(resolveDisputeBounty).mockResolvedValue(
      makeBounty({ status: "refunded", refundedTxHash: TX_HASH })
    );

    render(<DisputePanel bounty={makeBounty()} configuredArbiterAddress={ARBITER} />);

    await user.type(screen.getByTestId("tx-hash-input"), TX_HASH);
    await user.click(screen.getByTestId("resolve-refund-btn"));

    await waitFor(() =>
      expect(resolveDisputeBounty).toHaveBeenCalledWith(
        "BNTY-900",
        ARBITER,
        false,
        TX_HASH,
        { idempotencyKey: expect.any(String) }
      )
    );
    expect(await screen.findByTestId("dispute-success-alert")).toHaveTextContent(
      /refunded to maintainer/i
    );
  });

  it("recovers from a confirmation timeout without duplicating the arbiter submission", async () => {
    const user = userEvent.setup();
    vi.mocked(resolveDisputeBounty)
      .mockRejectedValueOnce(new Error("Request timed out while confirming the transaction"))
      .mockResolvedValueOnce(makeBounty({ status: "released", releasedTxHash: TX_HASH }));

    render(<DisputePanel bounty={makeBounty()} configuredArbiterAddress={ARBITER} />);

    await user.type(screen.getByTestId("tx-hash-input"), TX_HASH);
    await user.click(screen.getByTestId("resolve-release-btn"));

    expect(await screen.findByTestId("dispute-error-alert")).toHaveTextContent(
      /confirmation timed out/i
    );
    expect(screen.getByTestId("dispute-recovery-hint")).toBeInTheDocument();
    expect(screen.getByTestId("arbiter-address-input")).toHaveValue(ARBITER);
    expect(screen.getByTestId("tx-hash-input")).toHaveValue(TX_HASH);

    await user.click(screen.getByTestId("resolve-release-btn"));

    expect(await screen.findByTestId("dispute-success-alert")).toHaveTextContent(
      /released to contributor/i
    );
    expect(resolveDisputeBounty).toHaveBeenCalledTimes(2);
    const firstKey = vi.mocked(resolveDisputeBounty).mock.calls[0][4]?.idempotencyKey;
    const secondKey = vi.mocked(resolveDisputeBounty).mock.calls[1][4]?.idempotencyKey;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
    expect(vi.mocked(resolveDisputeBounty).mock.calls[1][2]).toBe(true);
  });

  it("does not allow a double click to submit two resolutions while one is in flight", async () => {
    let resolvePending: ((bounty: Bounty) => void) | undefined;
    vi.mocked(resolveDisputeBounty).mockImplementation(
      () =>
        new Promise<Bounty>((resolve) => {
          resolvePending = resolve;
        })
    );

    render(<DisputePanel bounty={makeBounty()} configuredArbiterAddress={ARBITER} />);

    const button = screen.getByTestId("resolve-release-btn");
    fireEvent.click(button);
    fireEvent.click(button);

    expect(resolveDisputeBounty).toHaveBeenCalledTimes(1);

    resolvePending?.(makeBounty({ status: "released" }));
    expect(await screen.findByTestId("dispute-success-alert")).toHaveTextContent(
      /released to contributor/i
    );
    expect(resolveDisputeBounty).toHaveBeenCalledTimes(1);
  });
});
