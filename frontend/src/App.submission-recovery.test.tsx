import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Bounty } from "./types";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
  Toaster: () => null,
}));

vi.mock("./api", () => ({
  createBounty: vi.fn(),
  exportReleasedPayoutsCsv: vi.fn(),
  getBounty: vi.fn(),
  listBounties: vi.fn(),
  listOpenIssues: vi.fn(),
  refundBounty: vi.fn(),
  releaseBounty: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
}));

import * as api from "./api";
import App from "./App";

const CONTRIBUTOR = "GA" + "A".repeat(54);

const mockBounty: Bounty = {
  id: "BNTY-300",
  repo: "ritik4ever/stellar-bounty-board",
  issueNumber: 1801,
  title: "PR submission recovery bounty",
  summary: "A test bounty for submission retry recovery.",
  maintainer: "GB" + "B".repeat(54),
  contributor: CONTRIBUTOR,
  tokenSymbol: "USDC",
  amount: 150,
  labels: [],
  status: "reserved",
  createdAt: 1_700_000_000,
  deadlineAt: 9_999_999_999,
  reservedAt: 1_700_000_100,
  version: 2,
  events: [],
};

function mockBrowserApis() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  vi.spyOn(window, "confirm").mockImplementation(() => true);
}

async function renderBoard() {
  vi.mocked(api.listBounties).mockResolvedValue({
    data: [mockBounty],
    total: 1,
    page: 1,
    pageSize: 10,
    hasMore: false,
  });
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.getBounty).mockResolvedValue(mockBounty);

  const result = render(<App />);
  await waitFor(() => expect(screen.getByText("PR submission recovery bounty")).toBeInTheDocument());
  return result;
}

async function openAndFillSubmission(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("action-button-submit"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Submit work" })).toBeInTheDocument());

  const prInput = screen.getByLabelText(/pull request or demo url/i);
  await user.type(prInput, "https://github.com/ritik4ever/stellar-bounty-board/pull/99");
  await user.type(screen.getByLabelText(/notes for the maintainer/i), "Preserved notes");
  for (const checkbox of screen.getAllByRole("checkbox")) {
    await user.click(checkbox);
  }
  return prInput;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserApis();
  window.history.pushState(null, "", "/");
  window.prompt = vi.fn();
  window.alert = vi.fn();
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
});

describe("PR submission reservation-expiry recovery (#1801)", () => {
  it("preserves entered data, re-reserves, and retries with the same idempotency key", async () => {
    const user = userEvent.setup();
    await renderBoard();
    const prInput = await openAndFillSubmission(user);

    const expiredError = Object.assign(new Error("Your reservation expired before this submission was saved."), {
      code: "RESERVATION_EXPIRED",
    });
    vi.mocked(api.submitBounty)
      .mockRejectedValueOnce(expiredError)
      .mockResolvedValueOnce({ ...mockBounty, status: "submitted", submissionUrl: (prInput as HTMLInputElement).value });
    vi.mocked(api.reserveBounty).mockResolvedValue({ ...mockBounty, status: "reserved" });

    await user.click(screen.getByRole("button", { name: "Submit work" }));

    expect(await screen.findByTestId("submission-recovery")).toBeInTheDocument();
    expect(screen.getByTestId("submission-recovery-message")).toHaveTextContent(/reservation expired/i);
    expect(screen.getByLabelText(/pull request or demo url/i)).toHaveValue(
      "https://github.com/ritik4ever/stellar-bounty-board/pull/99"
    );
    expect(screen.getByLabelText(/notes for the maintainer/i)).toHaveValue("Preserved notes");
    expect(screen.getByLabelText(/contributor stellar address/i)).toHaveValue(CONTRIBUTOR);

    const firstKey = vi.mocked(api.submitBounty).mock.calls[0][4]?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    await user.click(screen.getByTestId("submission-recover-btn"));

    await waitFor(() => expect(api.reserveBounty).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(2));

    expect(vi.mocked(api.reserveBounty).mock.calls[0][0]).toBe("BNTY-300");
    expect(vi.mocked(api.reserveBounty).mock.calls[0][1]).toBe(CONTRIBUTOR);
    expect(vi.mocked(api.reserveBounty).mock.calls[0][3]?.idempotencyKey).toBeTruthy();

    const secondCall = vi.mocked(api.submitBounty).mock.calls[1];
    expect(secondCall[2]).toBe("https://github.com/ritik4ever/stellar-bounty-board/pull/99");
    expect(secondCall[3]).toBe("Preserved notes");
    expect(secondCall[4]?.idempotencyKey).toBe(firstKey);
  });

  it("lets the contributor edit details after a failed submission without clearing the form", async () => {
    const user = userEvent.setup();
    await renderBoard();
    const prInput = await openAndFillSubmission(user);

    vi.mocked(api.submitBounty).mockRejectedValueOnce(new Error("Temporary network failure"));

    await user.click(screen.getByRole("button", { name: "Submit work" }));
    expect(await screen.findByTestId("submission-recovery")).toBeInTheDocument();

    await user.click(screen.getByTestId("submission-edit-btn"));
    expect(screen.queryByTestId("submission-recovery")).not.toBeInTheDocument();
    expect(prInput).toHaveValue("https://github.com/ritik4ever/stellar-bounty-board/pull/99");

    await user.clear(prInput);
    await user.type(prInput, "https://github.com/ritik4ever/stellar-bounty-board/pull/100");
    vi.mocked(api.submitBounty).mockResolvedValueOnce({
      ...mockBounty,
      status: "submitted",
      submissionUrl: "https://github.com/ritik4ever/stellar-bounty-board/pull/100",
    });

    await user.click(screen.getByRole("button", { name: "Submit work" }));

    await waitFor(() => expect(api.submitBounty).toHaveBeenCalledTimes(2));
    const editedCall = vi.mocked(api.submitBounty).mock.calls[1];
    expect(editedCall[2]).toBe("https://github.com/ritik4ever/stellar-bounty-board/pull/100");
    expect(editedCall[4]?.idempotencyKey).not.toBe(
      vi.mocked(api.submitBounty).mock.calls[0][4]?.idempotencyKey
    );
  });
});
