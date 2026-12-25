import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bounty } from "./types";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  Toaster: () => null,
}));

vi.mock("./api", () => ({
  bulkBountyAction: vi.fn(),
  createBounty: vi.fn(),
  exportReleasedPayoutsCsv: vi.fn(),
  getBounty: vi.fn(),
  listBounties: vi.fn(),
  listOpenIssues: vi.fn(),
  refundBountySigned: vi.fn(),
  releaseBountySigned: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
}));

import { toast } from "sonner";
import * as api from "./api";
import App from "./App";

const CONTRIBUTOR = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const REPO = "ritik4ever/stellar-bounty-board";
const VALID_PR = `https://github.com/${REPO}/pull/12`;
const signMessage = vi.fn().mockResolvedValue({ signature: "test-signature" });

const reservedBounty: Bounty = {
  id: "BNTY-1804",
  repo: REPO,
  issueNumber: 1804,
  title: "PR submission edge states",
  summary: "Cover wrong repository and expired reservation submission states.",
  maintainer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  contributor: CONTRIBUTOR,
  tokenSymbol: "USDC",
  amount: 150,
  labels: [],
  status: "reserved",
  createdAt: 1_700_000_000,
  deadlineAt: 9_999_999_999,
  version: 1,
  events: [],
};

function mockWalletDouble() {
  Object.defineProperty(window, "freighter", {
    configurable: true,
    writable: true,
    value: {
      isConnected: vi.fn().mockResolvedValue({ isConnected: true }),
      getPublicKey: vi.fn().mockResolvedValue(CONTRIBUTOR),
      getNetwork: vi.fn().mockResolvedValue({
        network: "TESTNET",
        networkPassphrase: "Test SDF Network ; September 2015",
      }),
      setNetwork: vi.fn().mockResolvedValue(undefined),
      signMessage,
    },
  });
}

async function renderReservedBoard() {
  vi.mocked(api.listBounties).mockResolvedValue({
    data: [reservedBounty],
    total: 1,
    page: 1,
    pageSize: 10,
    hasMore: false,
  });
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.getBounty).mockResolvedValue(reservedBounty);

  render(<App />);
  await waitFor(() => expect(screen.getByText(reservedBounty.title)).toBeInTheDocument());
}

async function openSubmissionModal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("action-button-submit"));
  await screen.findByRole("heading", { name: "Submit your work" });
}

async function fillSubmission(
  user: ReturnType<typeof userEvent.setup>,
  prLink: string,
  notes?: string,
) {
  const prInput = screen.getByLabelText(/pull request or demo url/i);
  await user.clear(prInput);
  await user.type(prInput, prLink);

  for (const checkbox of screen.getAllByRole("checkbox")) {
    if (checkbox.getAttribute("aria-checked") !== "true") {
      await user.click(checkbox);
    }
  }

  if (notes !== undefined) {
    const notesInput = screen.getByLabelText(/notes for the maintainer/i);
    await user.clear(notesInput);
    await user.type(notesInput, notes);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  signMessage.mockClear();
  mockWalletDouble();
  window.history.pushState(null, "", "/");
  window.alert = vi.fn();
  window.prompt = vi.fn();
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (callback) => {
      callback(0);
      return 0;
    };
  }
});

afterEach(() => {
  delete window.freighter;
});

describe("PR submission edge and failure states (#1804)", () => {
  it("blocks a PR URL from the wrong repository, keeps linked bounty/contributor, and submits the corrected PR once", async () => {
    const user = userEvent.setup();
    await renderReservedBoard();
    await openSubmissionModal(user);

    expect(screen.getByTestId("submission-linked-bounty")).toHaveTextContent(
      `${REPO} #1804`,
    );
    expect(screen.getByLabelText(/contributor stellar address/i)).toHaveValue(CONTRIBUTOR);

    await fillSubmission(user, "https://github.com/other/repo/pull/12", "Fixes #1804");
    await user.tab();

    expect(screen.getByText(/linked bounty repository \(ritik4ever\/stellar-bounty-board\)/i)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Submit work" });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(api.submitBounty).not.toHaveBeenCalled();

    await fillSubmission(user, VALID_PR, "Fixes #1804");
    vi.mocked(api.submitBounty).mockResolvedValue({
      ...reservedBounty,
      status: "submitted",
      submissionUrl: VALID_PR,
      notes: "Fixes #1804",
      version: 2,
    });

    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(1));
    expect(api.submitBounty).toHaveBeenCalledWith(
      reservedBounty.id,
      CONTRIBUTOR,
      VALID_PR,
      "Fixes #1804",
      { idempotencyKey: expect.stringMatching(/^submit-/) },
    );
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Submit your work" })).not.toBeInTheDocument(),
    );
    expect(toast.success).toHaveBeenCalledWith("PR submitted successfully!");
    expect(api.submitBounty).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("surfaces a server repository rejection, preserves the form, and recovers on a corrected PR", async () => {
    const user = userEvent.setup();
    const firstPr = `https://github.com/${REPO}/pull/41`;
    const secondPr = `https://github.com/${REPO}/pull/42`;

    vi.mocked(api.submitBounty)
      .mockRejectedValueOnce(
        new Error(`Submission URL repository must match bounty repo ${REPO}.`),
      )
      .mockResolvedValueOnce({
        ...reservedBounty,
        status: "submitted",
        submissionUrl: secondPr,
        version: 2,
      });

    await renderReservedBoard();
    await openSubmissionModal(user);
    await fillSubmission(user, firstPr, "Keep this note");

    await user.click(screen.getByRole("button", { name: "Submit work" }));

    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toHaveTextContent(/repository must match/i);
    expect(screen.getByTestId("submission-linked-bounty")).toHaveTextContent(`${REPO} #1804`);
    expect(screen.getByLabelText(/contributor stellar address/i)).toHaveValue(CONTRIBUTOR);
    expect(screen.getByLabelText(/pull request or demo url/i)).toHaveValue(firstPr);
    expect(screen.getByLabelText(/notes for the maintainer/i)).toHaveValue("Keep this note");
    expect(api.getBounty).toHaveBeenCalledWith(reservedBounty.id);
    expect(api.submitBounty).toHaveBeenCalledTimes(1);

    await fillSubmission(user, secondPr, "Keep this note");
    await user.click(screen.getByRole("button", { name: "Submit work" }));

    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(2));
    const firstKey = vi.mocked(api.submitBounty).mock.calls[0][4]?.idempotencyKey;
    const secondKey = vi.mocked(api.submitBounty).mock.calls[1][4]?.idempotencyKey;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);

    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Submit your work" })).not.toBeInTheDocument(),
    );
    expect(toast.success).toHaveBeenCalledWith("PR submitted successfully!");
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("reconciles a submit with a lost response as success without resubmitting", async () => {
    const user = userEvent.setup();
    vi.mocked(api.submitBounty).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.mocked(api.getBounty).mockResolvedValueOnce({
      ...reservedBounty,
      status: "submitted",
      submissionUrl: VALID_PR,
      version: 2,
    });

    await renderReservedBoard();
    await openSubmissionModal(user);
    await fillSubmission(user, VALID_PR);

    await user.click(screen.getByRole("button", { name: "Submit work" }));

    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Submit your work" })).not.toBeInTheDocument(),
    );
    expect(api.getBounty).toHaveBeenCalledWith(reservedBounty.id);
    expect(api.submitBounty).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("PR submitted successfully!");
    expect(toast.error).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("preserves the form and reports recovery when the reservation expires during submission", async () => {
    const user = userEvent.setup();
    vi.mocked(api.submitBounty).mockRejectedValueOnce(
      new Error("Only reserved bounties can be submitted."),
    );
    vi.mocked(api.getBounty).mockResolvedValueOnce({
      ...reservedBounty,
      status: "open",
      contributor: undefined,
      version: 2,
    });

    await renderReservedBoard();
    await openSubmissionModal(user);
    await fillSubmission(user, VALID_PR, "Already completed");

    await user.click(screen.getByRole("button", { name: "Submit work" }));

    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(1));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/reservation is no longer active/i);
    expect(alert).toHaveTextContent(/Open/i);
    expect(screen.getByRole("heading", { name: "Submit your work" })).toBeInTheDocument();
    expect(screen.getByTestId("submission-linked-bounty")).toHaveTextContent(`${REPO} #1804`);
    expect(screen.getByLabelText(/contributor stellar address/i)).toHaveValue(CONTRIBUTOR);
    expect(screen.getByLabelText(/pull request or demo url/i)).toHaveValue(VALID_PR);
    expect(screen.getByLabelText(/notes for the maintainer/i)).toHaveValue("Already completed");
    expect(api.getBounty).toHaveBeenCalledWith(reservedBounty.id);
    expect(api.submitBounty).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Submit your work" })).not.toBeInTheDocument(),
    );
  });
});
