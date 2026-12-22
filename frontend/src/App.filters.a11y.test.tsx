import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Bounty, PaginatedBountiesResponse } from "./types";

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
  refundBountySigned: vi.fn(),
  releaseBountySigned: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
  bulkBountyAction: vi.fn(),
}));

import * as api from "./api";
import App from "./App";

const bountyA: Bounty = {
  id: "BNTY-401",
  repo: "ritik4ever/stellar-bounty-board",
  issueNumber: 401,
  title: "Accessible filter controls",
  summary: "Ensure filters are keyboard and screen-reader accessible.",
  maintainer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  tokenSymbol: "USDC",
  amount: 200,
  labels: [{ name: "a11y", color: "0e8a16" }],
  status: "open",
  createdAt: 1_700_000_100,
  deadlineAt: 9_999_999_999,
  version: 1,
  events: [],
};

const bountyB: Bounty = {
  ...bountyA,
  id: "BNTY-402",
  issueNumber: 402,
  title: "Final page bounty",
  amount: 120,
  status: "reserved",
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

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserApis();
  window.history.pushState(null, "", "/");
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
});

describe("bounty board filters keyboard and screen-reader accessibility", () => {
  it("exposes accessible names, status/sort/query/count announcements, and resets cleanly via keyboard", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listBounties).mockResolvedValue({
      data: [bountyA],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });

    const { container } = render(<App />);

    await waitFor(() =>
      expect(screen.getByText("Accessible filter controls")).toBeInTheDocument()
    );

    const filterRegion = screen.getByRole("region", { name: "Bounty board filters" });
    expect(filterRegion).toBeInTheDocument();

    const searchInput = screen.getByRole("searchbox", { name: "Search bounties" });
    const allStatusBtn = screen.getByRole("button", { name: "Show all bounty statuses" });
    const openStatusBtn = screen.getByRole("button", { name: /Filter by Open/i });
    const sortSelect = screen.getByRole("combobox", { name: "Sort bounties" });
    const statusAnnouncement = screen.getByTestId("filter-status-announcement");

    expect(allStatusBtn).toHaveAttribute("aria-pressed", "true");
    expect(openStatusBtn).toHaveAttribute("aria-pressed", "false");
    expect(statusAnnouncement).toHaveAttribute("role", "status");
    expect(statusAnnouncement).toHaveAttribute("aria-live", "polite");
    expect(statusAnnouncement).toHaveTextContent(
      /Showing 1 of 1 bounty\. Final page \(page 1 of 1\)\. Status: All\. Sort: Newest first\./
    );

    // Select status and sort via keyboard/user interaction
    await user.click(openStatusBtn);
    await user.selectOptions(sortSelect, "reward-high");

    await waitFor(() => {
      expect(openStatusBtn).toHaveAttribute("aria-pressed", "true");
      expect(statusAnnouncement).toHaveTextContent(/Status: Open\. Sort: Highest reward\./);
    });

    expect(await axe(container)).toHaveNoViolations();

    // Abandon/reset the filter flow via Reset filters button
    const resetBtn = screen.getByTestId("reset-all-filters-btn");
    await user.click(resetBtn);

    await waitFor(() => {
      expect(allStatusBtn).toHaveAttribute("aria-pressed", "true");
      expect(sortSelect).toHaveValue("newest");
      expect(searchInput).toHaveFocus();
    });
  });

  it("announces an empty search and allows clearing filters", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listBounties).mockImplementation(async (params) => {
      if (params?.q === "nonexistent") {
        return { data: [], total: 0, page: 1, pageSize: 10, hasMore: false };
      }
      return { data: [bountyA], total: 1, page: 1, pageSize: 10, hasMore: false };
    });

    render(<App />);
    await waitFor(() =>
      expect(screen.getByText("Accessible filter controls")).toBeInTheDocument()
    );

    const searchInput = screen.getByRole("searchbox", { name: "Search bounties" });
    await user.type(searchInput, "nonexistent");

    await waitFor(() => {
      expect(screen.getByTestId("filter-status-announcement")).toHaveTextContent(
        /No bounties found for "nonexistent"\. 0 visible bounties\..*Query: "nonexistent"\./
      );
    });

    // Clear via Reset filters button to abandon the empty search
    await user.click(screen.getByTestId("reset-all-filters-btn"));
    await waitFor(() => {
      expect(searchInput).toHaveValue("");
      expect(screen.getByText("Accessible filter controls")).toBeInTheDocument();
    });
  });

  it("announces the final page of a filtered list", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listBounties).mockImplementation(async (params) => {
      if (params?.page === 2) {
        return { data: [bountyB], total: 11, page: 2, pageSize: 10, hasMore: false };
      }
      return { data: [bountyA], total: 11, page: 1, pageSize: 10, hasMore: true };
    });

    render(<App />);
    await waitFor(() =>
      expect(screen.getByText("Accessible filter controls")).toBeInTheDocument()
    );

    const statusAnnouncement = screen.getByTestId("filter-status-announcement");
    expect(statusAnnouncement).not.toHaveTextContent(/Final page/);

    await user.click(screen.getByRole("button", { name: "Next page" }));

    await waitFor(() => {
      expect(screen.getByText("Final page bounty")).toBeInTheDocument();
      expect(statusAnnouncement).toHaveTextContent(
        /Showing 1 of 11 bounties\. Final page \(page 2 of 2\)\./
      );
    });
  });

  it("ignores and announces an older request returning after filters change", async () => {
    const user = userEvent.setup();
    const firstRequest = createDeferred<PaginatedBountiesResponse>();
    const secondRequest = createDeferred<PaginatedBountiesResponse>();
    let callCount = 0;

    vi.mocked(api.listBounties).mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) return firstRequest.promise;
      return secondRequest.promise;
    });

    render(<App />);

    // Change filter before the first request resolves
    const openStatusBtn = screen.getByRole("button", { name: /Filter by Open/i });
    await user.click(openStatusBtn);

    // Newer request resolves first
    secondRequest.resolve({
      data: [bountyA],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });

    await waitFor(() =>
      expect(screen.getByText("Accessible filter controls")).toBeInTheDocument()
    );

    // Older request resolves late with stale data
    firstRequest.resolve({
      data: [bountyB],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });

    await waitFor(() => {
      expect(screen.getByTestId("filter-status-announcement")).toHaveTextContent(
        /Ignored outdated results for previous filters\./
      );
    });

    // Newer results remain visible, stale results were not rendered
    expect(screen.getByText("Accessible filter controls")).toBeInTheDocument();
    expect(screen.queryByText("Final page bounty")).not.toBeInTheDocument();
  });
});
