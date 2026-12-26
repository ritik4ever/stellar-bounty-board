import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SubmissionChecklistModal from "./SubmissionChecklistModal";
import type { Bounty } from "./types";

const bounty: Bounty = {
  id: "BNTY-300",
  repo: "ritik4ever/stellar-bounty-board",
  issueNumber: 300,
  title: "Keyboard navigation bounty",
  summary: "Make the bounty board fully keyboard navigable.",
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

function renderModal(overrides: Partial<React.ComponentProps<typeof SubmissionChecklistModal>> = {}) {
  return render(
    <SubmissionChecklistModal
      bounty={bounty}
      submitting={false}
      error={null}
      onSubmit={vi.fn()}
      onClose={vi.fn()}
      {...overrides}
    />,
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

// A syntactically valid Stellar public key (starts with 'G', 56 chars).
const VALID_KEY = "GA" + "A".repeat(54);

async function fillIdentityFields(user: ReturnType<typeof userEvent.setup>) {
  const contributor = screen.getByLabelText(/contributor stellar address/i);
  await user.clear(contributor);
  await user.type(contributor, VALID_KEY);
  await user.type(
    screen.getByLabelText(/pull request or demo url/i),
    "https://github.com/owner/repo/pull/1",
  );
}

// Fill in valid required fields and check every checklist item so the
// Submit button becomes enabled (and therefore part of the focus order).
async function completeForm(user: ReturnType<typeof userEvent.setup>) {
  await fillIdentityFields(user);
  for (const checkbox of screen.getAllByRole("checkbox")) {
    await user.click(checkbox);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Keyboard accessibility
// ─────────────────────────────────────────────────────────────────────────────

describe("SubmissionChecklistModal keyboard accessibility", () => {
  it("focuses the first input and traps focus while tabbing", async () => {
    const user = userEvent.setup();
    renderModal();

    const contributorInput = screen.getByLabelText(/contributor stellar address/i);
    await waitFor(() => expect(contributorInput).toHaveFocus());

    await completeForm(user);

    // completeForm leaves focus on the last checklist toggle; reset to the top.
    contributorInput.focus();
    fireEvent.keyDown(contributorInput, { key: "Tab" });
    expect(screen.getByLabelText(/pull request or demo url/i)).toHaveFocus();

    fireEvent.keyDown(screen.getByLabelText(/pull request or demo url/i), { key: "Tab" });
    expect(screen.getByRole("checkbox", { name: /pr is linked to the correct issue/i })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("checkbox", { name: /pr is linked to the correct issue/i }), { key: "Tab" });
    expect(screen.getByLabelText(/notes for the maintainer/i)).toHaveFocus();

    fireEvent.keyDown(screen.getByLabelText(/notes for the maintainer/i), { key: "Tab" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Tab" });
    expect(screen.getByRole("button", { name: "Submit work" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Submit work" }), { key: "Tab" });
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Tab" });
    expect(contributorInput).toHaveFocus();

    fireEvent.keyDown(contributorInput, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Submit work" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Submit work" }), { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Tab", shiftKey: true });
    expect(screen.getByLabelText(/notes for the maintainer/i)).toHaveFocus();
  });

  it("closes through Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderModal({ onClose });

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("has no axe violations", async () => {
    const { container } = renderModal();

    await waitFor(() => expect(screen.getByLabelText(/contributor stellar address/i)).toHaveFocus());
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Pre-flight validation
// ─────────────────────────────────────────────────────────────────────────────

describe("SubmissionChecklistModal pre-flight validation", () => {
  const requiredItems = [
    /pr is linked to the correct issue/i,
    /pr description explains the changes/i,
    /all ci checks pass/i,
  ];

  it("renders all three required checklist items", () => {
    renderModal();
    for (const item of requiredItems) {
      expect(screen.getByRole("checkbox", { name: item })).toBeInTheDocument();
    }
  });

  it("blocks submission until every checklist item is checked", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderModal({ onSubmit });

    // Valid identity fields, but no checklist items ticked yet.
    await fillIdentityFields(user);

    const submit = screen.getByRole("button", { name: "Submit work" });
    expect(submit).toBeDisabled();

    // Check items one at a time — submission stays blocked until the last one.
    const checkboxes = requiredItems.map((item) => screen.getByRole("checkbox", { name: item }));
    await user.click(checkboxes[0]);
    expect(submit).toBeDisabled();
    await user.click(checkboxes[1]);
    expect(submit).toBeDisabled();

    // Attempting to submit while still incomplete must not fire onSubmit.
    await user.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(checkboxes[2]);
    expect(submit).toBeEnabled();

    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps submission blocked when checklist is complete but PR link is missing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderModal({ onSubmit });

    const contributor = screen.getByLabelText(/contributor stellar address/i);
    await user.clear(contributor);
    await user.type(contributor, VALID_KEY);
    for (const item of requiredItems) {
      await user.click(screen.getByRole("checkbox", { name: item }));
    }

    const submit = screen.getByRole("button", { name: "Submit work" });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not submit when the modal is cancelled", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    renderModal({ onSubmit, onClose });

    await fillIdentityFields(user);
    for (const item of requiredItems) {
      await user.click(screen.getByRole("checkbox", { name: item }));
    }

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Screen-reader identity context
// ─────────────────────────────────────────────────────────────────────────────

describe("SubmissionChecklistModal screen-reader identity", () => {
  it("displays the bounty repo and issue number for AT users", () => {
    renderModal();

    // The visible identity summary should link to the GitHub issue.
    const issueLink = screen.getByRole("link", {
      name: /view issue #300 in ritik4ever\/stellar-bounty-board on github/i,
    });
    expect(issueLink).toBeInTheDocument();
    expect(issueLink).toHaveAttribute(
      "href",
      "https://github.com/ritik4ever/stellar-bounty-board/issues/300",
    );
  });

  it("includes the bounty title in the visible identity block", () => {
    renderModal();
    // The title appears in both the identity <dd> and the intro paragraph <strong>.
    const matches = screen.getAllByText("Keyboard navigation bounty");
    expect(matches.length).toBeGreaterThanOrEqual(1);
  });

  it("includes the contributor address in the visible identity block when set", () => {
    renderModal();
    expect(
      screen.getByText("GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGKCEL9LGAQLHFLQ2GN7SY"),
    ).toBeInTheDocument();
  });

  it("renders a hidden description that names the bounty, issue, and repo", () => {
    renderModal();
    const desc = document.getElementById("submission-modal-description");
    expect(desc).not.toBeNull();
    expect(desc?.textContent).toMatch(/Keyboard navigation bounty/);
    expect(desc?.textContent).toMatch(/issue #300/);
    expect(desc?.textContent).toMatch(/ritik4ever\/stellar-bounty-board/);
  });

  it("updates the hidden description as the contributor address is typed", async () => {
    const user = userEvent.setup();
    renderModal();

    const input = screen.getByLabelText(/contributor stellar address/i);
    await user.clear(input);
    await user.type(input, VALID_KEY);

    const desc = document.getElementById("submission-modal-description");
    expect(desc?.textContent).toMatch(new RegExp(VALID_KEY));
  });

  it("updates the hidden description as the PR URL is typed", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      "https://github.com/ritik4ever/stellar-bounty-board/pull/42",
    );

    const desc = document.getElementById("submission-modal-description");
    expect(desc?.textContent).toMatch(
      /https:\/\/github\.com\/ritik4ever\/stellar-bounty-board\/pull\/42/,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Wrong-repository PR URL detection
// ─────────────────────────────────────────────────────────────────────────────

describe("SubmissionChecklistModal wrong-repo PR URL", () => {
  it("shows no warning when the PR URL matches the bounty repo", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      "https://github.com/ritik4ever/stellar-bounty-board/pull/42",
    );

    expect(screen.queryByTestId("wrong-repo-warning")).not.toBeInTheDocument();
  });

  it("shows a warning when the PR URL is from a different repo", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      "https://github.com/someone/other-project/pull/7",
    );

    const warning = await screen.findByTestId("wrong-repo-warning");
    expect(warning).toBeInTheDocument();
    expect(warning).toHaveTextContent(/someone\/other-project/i);
    expect(warning).toHaveTextContent(/ritik4ever\/stellar-bounty-board/i);
  });

  it("announces the wrong-repo mismatch in the polite live region", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      "https://github.com/someone/other-project/pull/7",
    );

    const liveRegion = screen.getByTestId("submission-live-region");
    expect(liveRegion).toHaveTextContent(/someone\/other-project/i);
    expect(liveRegion).toHaveTextContent(/ritik4ever\/stellar-bounty-board/i);
  });

  it("marks the PR URL input as aria-invalid when the repo does not match", async () => {
    const user = userEvent.setup();
    renderModal();

    const prInput = screen.getByLabelText(/pull request or demo url/i);
    await user.type(prInput, "https://github.com/someone/other-project/pull/7");

    expect(prInput).toHaveAttribute("aria-invalid", "true");
  });

  it("does not block submission on a wrong-repo URL (warning, not error)", async () => {
    // Wrong-repo is a warning: the submit button remains enabled so the user
    // can override if they intentionally link a demo in a fork.
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderModal({ onSubmit });

    const contributor = screen.getByLabelText(/contributor stellar address/i);
    await user.clear(contributor);
    await user.type(contributor, VALID_KEY);
    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      "https://github.com/someone/other-project/pull/7",
    );

    for (const checkbox of screen.getAllByRole("checkbox")) {
      await user.click(checkbox);
    }

    const submit = screen.getByRole("button", { name: "Submit work" });
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("clears the wrong-repo warning when the URL is corrected", async () => {
    const user = userEvent.setup();
    renderModal();

    const prInput = screen.getByLabelText(/pull request or demo url/i);
    await user.type(prInput, "https://github.com/someone/other-project/pull/7");
    expect(await screen.findByTestId("wrong-repo-warning")).toBeInTheDocument();

    await user.clear(prInput);
    await user.type(prInput, "https://github.com/ritik4ever/stellar-bounty-board/pull/42");
    expect(screen.queryByTestId("wrong-repo-warning")).not.toBeInTheDocument();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Reservation-expiry announcements
// ─────────────────────────────────────────────────────────────────────────────

describe("SubmissionChecklistModal reservation expiry", () => {
  it("shows no expiry banner when the deadline is far in the future", () => {
    renderModal({ bounty: { ...bounty, deadlineAt: 9_999_999_999 } });

    expect(screen.queryByTestId("reservation-expired-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reservation-expiring-banner")).not.toBeInTheDocument();
  });

  it("shows the expiring-soon warning when fewer than 5 minutes remain", () => {
    const soonDeadline = Math.floor(Date.now() / 1000) + 60; // 1 minute from now
    renderModal({ bounty: { ...bounty, deadlineAt: soonDeadline } });

    expect(screen.getByTestId("reservation-expiring-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("reservation-expired-banner")).not.toBeInTheDocument();
  });

  it("announces the expiry-imminent state in the polite live region", () => {
    const soonDeadline = Math.floor(Date.now() / 1000) + 60;
    renderModal({ bounty: { ...bounty, deadlineAt: soonDeadline } });

    const liveRegion = screen.getByTestId("submission-live-region");
    expect(liveRegion).toHaveTextContent(/your reservation expires in/i);
  });

  it("shows the expired banner and blocks submission when the deadline has passed", () => {
    const pastDeadline = Math.floor(Date.now() / 1000) - 10; // 10 s ago
    renderModal({ bounty: { ...bounty, deadlineAt: pastDeadline } });

    expect(screen.getByTestId("reservation-expired-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("reservation-expiring-banner")).not.toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Submit work" })).toBeDisabled();
  });

  it("announces expiry in the assertive live region when the deadline has passed", () => {
    const pastDeadline = Math.floor(Date.now() / 1000) - 10;
    renderModal({ bounty: { ...bounty, deadlineAt: pastDeadline } });

    const assertiveRegion = screen.getByTestId("submission-assertive-region");
    expect(assertiveRegion).toHaveTextContent(/your reservation has expired/i);
  });

  it("disables form inputs when the reservation has expired", () => {
    const pastDeadline = Math.floor(Date.now() / 1000) - 10;
    renderModal({ bounty: { ...bounty, deadlineAt: pastDeadline } });

    expect(screen.getByLabelText(/contributor stellar address/i)).toBeDisabled();
    expect(screen.getByLabelText(/pull request or demo url/i)).toBeDisabled();
    for (const cb of screen.getAllByRole("checkbox")) {
      expect(cb).toBeDisabled();
    }
  });

  it("transitions from expiring-soon to expired after the deadline crosses zero", () => {
    vi.useFakeTimers();
    const inTwoSeconds = Math.floor(Date.now() / 1000) + 2;
    renderModal({ bounty: { ...bounty, deadlineAt: inTwoSeconds } });

    // Initially imminent
    expect(screen.getByTestId("reservation-expiring-banner")).toBeInTheDocument();

    // Advance past the deadline
    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(screen.getByTestId("reservation-expired-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("reservation-expiring-banner")).not.toBeInTheDocument();

    vi.useRealTimers();
  });

  it("moves focus to the expired banner when the deadline crosses zero", () => {
    vi.useFakeTimers();
    try {
      const inTwoSeconds = Math.floor(Date.now() / 1000) + 2;
      renderModal({ bounty: { ...bounty, deadlineAt: inTwoSeconds } });

      // Before expiry: no expired banner yet.
      expect(screen.queryByTestId("reservation-expired-banner")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      // After expiry: the banner must exist and have focus.
      const banner = screen.getByTestId("reservation-expired-banner");
      expect(banner).toBeInTheDocument();
      expect(banner).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no axe violations when the reservation is expired", async () => {
    // Run with real timers — fake timers can break axe's internal async logic.
    vi.useRealTimers();
    const pastDeadline = Math.floor(Date.now() / 1000) - 10;
    const { container } = renderModal({ bounty: { ...bounty, deadlineAt: pastDeadline } });

    expect(await axe(container)).toHaveNoViolations();
  }, 10_000);
});
