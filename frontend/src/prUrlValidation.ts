const GITHUB_PR_URL_REGEX =
  /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)\/pull\/(\d+)$/;

export interface ParsedGithubPrUrl {
  url: string;
  owner: string;
  repoName: string;
  repo: string;
  pullNumber: number;
}

/**
 * Mirrors the backend contract in `backend/src/validation/prUrl.ts`:
 * `https://github.com/<owner>/<repo>/pull/<number>` with no trailing slash,
 * query string, fragment, or extra path segments.
 */
export function parseGithubPrUrl(value: string): ParsedGithubPrUrl | null {
  const trimmed = value.trim();
  const match = GITHUB_PR_URL_REGEX.exec(trimmed);
  if (!match) return null;
  return {
    url: trimmed,
    owner: match[1],
    repoName: match[2],
    repo: `${match[1]}/${match[2]}`,
    pullNumber: Number(match[3]),
  };
}

export function validateSubmissionPrUrl(
  value: string,
  bountyRepo: string,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Pull request URL is required";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "Enter a valid URL (e.g. https://github.com/owner/repo/pull/1)";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "URL must start with http:// or https://";
  }

  if (parsed.hostname !== "github.com") {
    return "Submission URL must be from github.com";
  }

  const pathParts = parsed.pathname.split("/").filter(Boolean);
  if (pathParts.length < 3 || pathParts[2] !== "pull") {
    return "Submission URL must contain a /pull/ segment";
  }

  const pr = parseGithubPrUrl(trimmed);
  if (!pr) {
    return "Submission URL must follow format https://github.com/<owner>/<repo>/pull/<number>";
  }

  if (pr.repo !== bountyRepo) {
    return `Submission URL repository must match bounty repo ${bountyRepo}. This URL points to ${pr.repo}.`;
  }

  return null;
}
