import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bounty } from "./types";

const submittedBounty: Bounty = {
  id: "BNTY-1804",
  repo: "ritik4ever/stellar-bounty-board",
  issueNumber: 1804,
  title: "PR submission edge states",
  summary: "Test submission idempotency.",
  maintainer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  contributor: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  tokenSymbol: "USDC",
  amount: 150,
  labels: [],
  status: "submitted",
  submissionUrl: "https://github.com/ritik4ever/stellar-bounty-board/pull/12",
  createdAt: 1_700_000_000,
  deadlineAt: 9_999_999_999,
  version: 2,
  events: [],
};

function okResponse(data: unknown) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("submitBounty idempotency key", () => {
  it("sends the Idempotency-Key header when supplied", async () => {
    const mockFetch = vi.fn().mockResolvedValue(okResponse(submittedBounty));
    vi.stubGlobal("fetch", mockFetch);

    const { submitBounty } = await import("./api");
    await submitBounty(
      submittedBounty.id,
      submittedBounty.contributor!,
      submittedBounty.submissionUrl!,
      undefined,
      { idempotencyKey: "submit-BNTY-1804-key" },
    );

    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "submit-BNTY-1804-key",
    );
  });

  it("omits the Idempotency-Key header when no key is supplied", async () => {
    const mockFetch = vi.fn().mockResolvedValue(okResponse(submittedBounty));
    vi.stubGlobal("fetch", mockFetch);

    const { submitBounty } = await import("./api");
    await submitBounty(
      submittedBounty.id,
      submittedBounty.contributor!,
      submittedBounty.submissionUrl!,
    );

    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBeUndefined();
  });
});
