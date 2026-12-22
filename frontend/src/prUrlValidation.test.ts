import { describe, expect, it } from "vitest";

import { parseGithubPrUrl, validateSubmissionPrUrl } from "./prUrlValidation";

describe("parseGithubPrUrl", () => {
  it("parses an exact GitHub pull request URL", () => {
    expect(
      parseGithubPrUrl(
        "  https://github.com/ritik4ever/stellar-bounty-board/pull/1803  ",
      ),
    ).toEqual({
      url: "https://github.com/ritik4ever/stellar-bounty-board/pull/1803",
      owner: "ritik4ever",
      repoName: "stellar-bounty-board",
      repo: "ritik4ever/stellar-bounty-board",
      pullNumber: 1803,
    });
  });

  it.each([
    "https://github.com/owner/repo/pull/1/",
    "https://github.com/owner/repo/pull/1?w=1",
    "https://github.com/owner/repo/pull/1#discussion",
    "https://github.com/owner/repo/pull/1/files",
    "https://github.com/owner/repo/issues/1",
    "https://www.github.com/owner/repo/pull/1",
    "http://github.com/owner/repo/pull/1",
    "torrent://github.com/owner/repo/pull/1",
    "https://github.com/owner/repo/pull/abc",
    "",
  ])("returns null for non-canonical input %s", (input) => {
    expect(parseGithubPrUrl(input)).toBeNull();
  });
});

describe("validateSubmissionPrUrl", () => {
  const bountyRepo = "ritik4ever/stellar-bounty-board";

  it("accepts a PR URL in the bounty repository", () => {
    expect(
      validateSubmissionPrUrl(
        "https://github.com/ritik4ever/stellar-bounty-board/pull/1803",
        bountyRepo,
      ),
    ).toBeNull();
    expect(
      validateSubmissionPrUrl(
        "  https://github.com/ritik4ever/stellar-bounty-board/pull/1803  ",
        bountyRepo,
      ),
    ).toBeNull();
  });

  it("requires a URL", () => {
    expect(validateSubmissionPrUrl("", bountyRepo)).toBe(
      "Pull request URL is required",
    );
    expect(validateSubmissionPrUrl("   ", bountyRepo)).toBe(
      "Pull request URL is required",
    );
  });

  it("rejects malformed URLs", () => {
    expect(validateSubmissionPrUrl("not a url", bountyRepo)).toBe(
      "Enter a valid URL (e.g. https://github.com/owner/repo/pull/1)",
    );
  });

  it("rejects non-http protocols", () => {
    expect(validateSubmissionPrUrl("ftp://github.com/owner/repo/pull/1", bountyRepo)).toBe(
      "URL must start with http:// or https://",
    );
  });

  it.each([
    "https://example.com/owner/repo/pull/1",
    "https://www.github.com/owner/repo/pull/1",
    "https://github.com.evil.example/owner/repo/pull/1",
  ])("rejects non-github.com host %s", (input) => {
    expect(validateSubmissionPrUrl(input, bountyRepo)).toBe(
      "Submission URL must be from github.com",
    );
  });

  it("rejects URLs without a /pull/ path segment", () => {
    expect(
      validateSubmissionPrUrl("https://github.com/owner/repo/issues/1", bountyRepo),
    ).toBe("Submission URL must contain a /pull/ segment");
  });

  it.each([
    "http://github.com/ritik4ever/stellar-bounty-board/pull/1803",
    "https://github.com/ritik4ever/stellar-bounty-board/pull/1803/",
    "https://github.com/ritik4ever/stellar-bounty-board/pull/1803?w=1",
    "https://github.com/ritik4ever/stellar-bounty-board/pull/1803#discussion",
    "https://github.com/ritik4ever/stellar-bounty-board/pull/1803/files",
  ])("rejects non-canonical PR URL %s", (input) => {
    expect(validateSubmissionPrUrl(input, bountyRepo)).toBe(
      "Submission URL must follow format https://github.com/<owner>/<repo>/pull/<number>",
    );
  });

  it("rejects a PR URL from a different repository and names both repositories", () => {
    expect(
      validateSubmissionPrUrl(
        "https://github.com/other-org/other-repo/pull/1803",
        bountyRepo,
      ),
    ).toBe(
      "Submission URL repository must match bounty repo ritik4ever/stellar-bounty-board. This URL points to other-org/other-repo.",
    );
  });
});
