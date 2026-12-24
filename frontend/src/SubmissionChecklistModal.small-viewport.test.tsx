import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SubmissionChecklistModal from "./SubmissionChecklistModal";
import type { Bounty } from "./types";

const bounty: Bounty = {
  id: "BNTY-1803",
  repo: "ritik4ever/stellar-bounty-board",
  issueNumber: 1803,
  title: "Keep the PR submission form usable at narrow widths",
  summary: "Verify the submission modal at 320px and 200% text zoom.",
  maintainer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  contributor: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGKCEL9LGAQLHFLQ2GN7SY",
  tokenSymbol: "USDC",
  amount: 150,
  labels: [],
  status: "reserved",
  createdAt: 1_700_000_000,
  deadlineAt: 9_999_999_999,
  version: 1,
  events: [],
};

const VALID_KEY = "GA" + "A".repeat(54);
const WRONG_REPO_URL = "https://github.com/other-org/other-repo/pull/1803";
const MATCHING_URL = "https://github.com/ritik4ever/stellar-bounty-board/pull/1803";

function renderInNarrowZoomViewport(
  overrides: Partial<React.ComponentProps<typeof SubmissionChecklistModal>> = {},
) {
  return render(
    <div
      data-testid="narrow-zoom-viewport"
      style={{ width: "320px", maxWidth: "320px", fontSize: "200%" }}
    >
      <SubmissionChecklistModal
        bounty={bounty}
        submitting={false}
        error={null}
        onSubmit={vi.fn()}
        onClose={vi.fn()}
        {...overrides}
      />
    </div>,
  );
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
});

describe("SubmissionChecklistModal narrow viewport and 200% text zoom (#1803)", () => {
  it("keeps wrong-repository PR context and every control readable without clipping", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const { container } = renderInNarrowZoomViewport({ onSubmit });

    expect(screen.getByTestId("narrow-zoom-viewport")).toHaveStyle({
      width: "320px",
      maxWidth: "320px",
      fontSize: "200%",
    });

    const modal = container.querySelector(".submission-modal");
    expect(modal).toBeInTheDocument();
    expect(
      modal?.querySelector(".submission-modal__header .modal-close-btn"),
    ).toBe(screen.getByRole("button", { name: "Close" }));

    const contributor = screen.getByLabelText(/contributor stellar address/i);
    await waitFor(() => expect(contributor).toHaveFocus());
    await user.clear(contributor);
    await user.type(contributor, VALID_KEY);

    const prInput = screen.getByLabelText(/pull request url/i);
    await user.type(prInput, WRONG_REPO_URL);
    fireEvent.blur(prInput);

    expect(prInput).toHaveAttribute("aria-invalid", "true");
    expect(prInput).toHaveValue(WRONG_REPO_URL);
    expect(contributor).toHaveValue(VALID_KEY);
    expect(
      document.getElementById("prlink-error"),
    ).toHaveTextContent(
      "Submission URL repository must match bounty repo ritik4ever/stellar-bounty-board. This URL points to other-org/other-repo.",
    );

    expect(
      screen.getByRole("link", {
        name: /open linked issue #1803 in ritik4ever\/stellar-bounty-board/i,
      }),
    ).toHaveAttribute(
      "href",
      "https://github.com/ritik4ever/stellar-bounty-board/issues/1803",
    );
    expect(screen.getByText("Linked bounty")).toBeInTheDocument();
    expect(screen.getByText(VALID_KEY)).toBeInTheDocument();
    expect(screen.getByText(WRONG_REPO_URL)).toBeInTheDocument();

    for (const checkbox of screen.getAllByRole("checkbox")) {
      await user.click(checkbox);
    }
    const submit = screen.getByRole("button", { name: "Submit work" });
    expect(submit).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("keeps a server rejection, submitted PR URL, and contributor readable at narrow widths", async () => {
    const { container } = renderInNarrowZoomViewport({
      initialData: {
        contributor: VALID_KEY,
        prLink: MATCHING_URL,
        testsWritten: false,
        notes: "Ready for review",
      },
      error: "Submission failed because the pull request could not be verified.",
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("error-banner");
    expect(alert).toHaveTextContent(
      "Submission failed because the pull request could not be verified.",
    );
    expect(screen.getByLabelText(/contributor stellar address/i)).toHaveValue(VALID_KEY);
    expect(screen.getByLabelText(/pull request url/i)).toHaveValue(MATCHING_URL);
    expect(screen.getByText(MATCHING_URL)).toBeInTheDocument();
    expect(screen.getByText(VALID_KEY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
