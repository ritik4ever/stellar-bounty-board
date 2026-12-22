import type {
  Bounty,
  BountyEvent,
  CreateBountyPayload,
  GlobalMetrics,
  MaintainerMetrics,
  OpenIssue,
  NotificationPreferences,
} from './types';
import {
  BountyStatus as ContractBountyStatus,
  ContractError,
  CONTRACT_ERROR_LABELS,
  frontendStatusToContract,
} from './generated';

const API_BASE = import.meta.env.VITE_API_URL ?? '/api';
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const READ_RETRY_ATTEMPTS = 3;
const READ_RETRY_BASE_DELAY_MS = 500;

type ApiBody<T> = T & { error?: string };

type RequestOptions = RequestInit & {
  retry?: boolean;
  retryAttempts?: number;
  retryLabel?: string;
};

type SignedMaintainerActionPayload<Action extends 'release' | 'refund'> = {
  maintainer: string;
  transactionHash?: string;
  action: Action;
  bountyId: string;
  timestamp: number;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly currentVersion?: number;
  readonly currentStatus?: string;
  readonly requestId?: string;

  constructor(message: string, status: number, body: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = typeof body.code === 'string' ? body.code : undefined;
    this.currentVersion =
      typeof body.currentVersion === 'number' ? body.currentVersion : undefined;
    this.currentStatus = typeof body.currentStatus === 'string' ? body.currentStatus : undefined;
    this.requestId = typeof body.requestId === 'string' ? body.requestId : undefined;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as ApiBody<T> & Record<string, unknown>;

  if (!response.ok) {
    const message =
      typeof body.error === 'string' && body.error ? body.error : 'Unexpected API error';
    throw new ApiError(message, response.status, body as Record<string, unknown>);
  }

  return body;
}

function parseFilenameFromContentDisposition(header: string | null): string | null {
  if (!header) {
    return null;
  }

  const match = header.match(/filename\*?=(?:UTF-8''|")?([^";]+)"?/i);

  if (!match?.[1]) {
    return null;
  }

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isRetryableResponse(response: Response): boolean {
  return RETRYABLE_STATUSES.has(response.status);
}

function isRetryableError(error: unknown): boolean {
  return error instanceof TypeError;
}

function formatRetryError(label: string, attempts: number, reason?: string): Error {
  const suffix = reason ? ` Last error: ${reason}` : '';

  return new Error(
    `${label} failed after ${attempts} attempts due to a temporary backend issue. Please try again in a moment.${suffix}`
  );
}

function ensureRequestId(headers: Record<string, string>) {
  if (!headers['X-Request-ID'] && !headers['x-request-id']) {
    headers['X-Request-ID'] =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2) + Date.now().toString(36);
  }
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    retry = true,
    retryAttempts = READ_RETRY_ATTEMPTS,
    retryLabel = 'Request',
    ...init
  } = options;

  const headers = { ...((init.headers || {}) as Record<string, string>) };
  ensureRequestId(headers);
  init.headers = headers;

  let lastError: unknown;

  for (let attempt = 1; attempt <= retryAttempts; attempt += 1) {
    try {
      const response = await fetch(`${API_BASE}${path}`, init);

      if (retry && isRetryableResponse(response) && attempt < retryAttempts) {
        await wait(READ_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }

      if (retry && isRetryableResponse(response) && attempt === retryAttempts) {
        const body = (await response.json().catch(() => ({}))) as ApiBody<T>;
        throw formatRetryError(retryLabel, retryAttempts, body.error ?? `HTTP ${response.status}`);
      }

      return parseResponse<T>(response);
    } catch (error) {
      lastError = error;

      if (!retry || !isRetryableError(error)) {
        throw error;
      }

      if (attempt === retryAttempts) {
        const message = error instanceof Error ? error.message : undefined;
        throw formatRetryError(retryLabel, retryAttempts, message);
      }

      await wait(READ_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }

  const message = lastError instanceof Error ? lastError.message : undefined;
  throw formatRetryError(retryLabel, retryAttempts, message);
}

async function requestBlob(
  path: string,
  options: RequestOptions = {}
): Promise<{ blob: Blob; filename: string | null }> {
  const {
    retry = true,
    retryAttempts = READ_RETRY_ATTEMPTS,
    retryLabel = 'Request',
    ...init
  } = options;

  const headers = { ...((init.headers || {}) as Record<string, string>) };
  ensureRequestId(headers);
  init.headers = headers;

  let lastError: unknown;

  for (let attempt = 1; attempt <= retryAttempts; attempt += 1) {
    try {
      const response = await fetch(`${API_BASE}${path}`, init);

      if (retry && isRetryableResponse(response) && attempt < retryAttempts) {
        await wait(READ_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }

      if (retry && isRetryableResponse(response) && attempt === retryAttempts) {
        const contentType = response.headers.get('content-type') ?? '';

        if (contentType.includes('application/json')) {
          const body = (await response.json().catch(() => ({}))) as ApiBody<{
            error?: string;
          }>;

          throw formatRetryError(
            retryLabel,
            retryAttempts,
            body.error ?? `HTTP ${response.status}`
          );
        }

        const text = await response.text().catch(() => '');
        throw formatRetryError(retryLabel, retryAttempts, text || `HTTP ${response.status}`);
      }

      if (!response.ok) {
        const contentType = response.headers.get('content-type') ?? '';

        if (contentType.includes('application/json')) {
          const body = (await response.json().catch(() => ({}))) as ApiBody<{
            error?: string;
          }>;

          throw new Error(body.error ?? 'Unexpected API error');
        }

        const text = await response.text().catch(() => '');
        throw new Error(text || `Request failed with HTTP ${response.status}`);
      }

      const filename = parseFilenameFromContentDisposition(
        response.headers.get('content-disposition')
      );
      const blob = await response.blob();

      return { blob, filename };
    } catch (error) {
      lastError = error;

      if (!retry || !isRetryableError(error)) {
        throw error;
      }

      if (attempt === retryAttempts) {
        const message = error instanceof Error ? error.message : undefined;
        throw formatRetryError(retryLabel, retryAttempts, message);
      }

      await wait(READ_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }

  const message = lastError instanceof Error ? lastError.message : undefined;
  throw formatRetryError(retryLabel, retryAttempts, message);
}

export type BountyListOptions = {
  page: number;
  limit: number;
  q?: string;
  repo?: string;
  contributor?: string;
  maintainer?: string;
  minReward?: string;
  maxReward?: string;
  status?: string;
  tokenSymbol?: string;
  sort?: string;
  order?: string;
};

export type PaginatedBountyList = {
  data: Bounty[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

export async function listBounties(
  options: BountyListOptions,
  signal?: AbortSignal
): Promise<PaginatedBountyList> {
  const params = new URLSearchParams({ page: String(options.page), limit: String(options.limit) });
  for (const key of [
    'q',
    'repo',
    'contributor',
    'maintainer',
    'minReward',
    'maxReward',
    'status',
    'tokenSymbol',
    'sort',
    'order',
  ] as const) {
    const value = options[key];
    if (value) params.set(key, value);
  }
  const body = await requestJson<PaginatedBountyList>(`/bounties?${params.toString()}`, {
    retry: true,
    retryLabel: 'Loading bounties',
    signal,
  });

  return body;
}

export async function listAllBounties(
  options: Omit<BountyListOptions, 'page' | 'limit'> = {},
  signal?: AbortSignal
): Promise<Bounty[]> {
  const bounties: Bounty[] = [];
  let page = 1;

  while (true) {
    const response = await listBounties({ ...options, page, limit: 100 }, signal);
    bounties.push(...response.data);
    if (!response.hasMore) return bounties;
    page += 1;
  }
}

export async function getBounty(id: string, signal?: AbortSignal): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}`, {
    retry: true,
    signal,
  });

  return body.data;
}

export async function createBounty(payload: CreateBountyPayload): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>('/bounties', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return body.data;
}

export type IdempotentRequestOptions = {
  idempotencyKey?: string;
};

export async function reserveBounty(
  id: string,
  contributor: string,
  expectedVersion?: number,
  options?: IdempotentRequestOptions
): Promise<Bounty> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options?.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/reserve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ contributor, expectedVersion }),
  });

  return body.data;
}

export async function submitBounty(
  id: string,
  contributor: string,
  submissionUrl: string,
  notes?: string,
  options?: IdempotentRequestOptions
): Promise<Bounty> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options?.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/submit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ contributor, submissionUrl, notes }),
  });

  return body.data;
}

/**
 * Signed release action - requires a Freighter signature.
 * The caller must sign the exact payload sent in the request body.
 */
export async function releaseBountySigned(
  id: string,
  payload: SignedMaintainerActionPayload<'release'>,
  signature: string,
  publicKey: string
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/release`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-stellar-signature': signature,
      'x-stellar-public-key': publicKey,
    },
    body: JSON.stringify(payload),
  });

  return body.data;
}

/**
 * Signed refund action - requires a Freighter signature.
 * The caller must sign the exact payload sent in the request body.
 */
export async function refundBountySigned(
  id: string,
  payload: SignedMaintainerActionPayload<'refund'>,
  signature: string,
  publicKey: string
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/refund`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-stellar-signature': signature,
      'x-stellar-public-key': publicKey,
    },
    body: JSON.stringify(payload),
  });

  return body.data;
}

/**
 * Legacy release function without Freighter signing.
 * Use releaseBountySigned() for the signed flow.
 */
export async function releaseBounty(
  id: string,
  maintainer: string,
  transactionHash?: string
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maintainer, transactionHash }),
  });

  return body.data;
}

/**
 * Legacy refund function without Freighter signing.
 * Use refundBountySigned() for the signed flow.
 */
export async function disputeBounty(
  id: string,
  contributor: string,
  reason: string
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/dispute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contributor, reason }),
  });

  return body.data;
}

export async function resolveDisputeBounty(
  id: string,
  arbiter: string,
  release: boolean,
  transactionHash?: string,
  options?: IdempotentRequestOptions
): Promise<Bounty> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options?.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/resolve-dispute`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ arbiter, release, transactionHash }),
  });

  return body.data;
}

export async function refundBounty(
  id: string,
  maintainer: string,
  transactionHash?: string
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maintainer, transactionHash }),
  });

  return body.data;
}

/** Per-item outcome for a bulk release/refund action (#829). */
export type BulkActionResult = {
  bountyId: string;
  success: boolean;
  status?: string;
  error?: string;
};

export type BulkActionResponse = {
  action: 'release' | 'refund';
  results: BulkActionResult[];
  succeeded: number;
  failed: number;
};

/**
 * Apply a maintainer `release` or `refund` transition to many bounties in one
 * admin-authenticated request. The backend processes each bounty
 * independently and returns per-item results, so partial failures never hide
 * partial successes.
 *
 * @param adminKey Raw admin API key, sent via the `x-admin-api-key` header.
 */
export async function bulkBountyAction(
  action: 'release' | 'refund',
  bountyIds: string[],
  maintainer: string,
  adminKey: string,
  transactionHash?: string
): Promise<BulkActionResponse> {
  const body = await requestJson<{ data: BulkActionResponse }>('/bounties/bulk-action', {
    method: 'POST',
    retry: false,
    retryLabel: 'Bulk action',
    headers: {
      'Content-Type': 'application/json',
      'x-admin-api-key': adminKey,
    },
    body: JSON.stringify({ action, bountyIds, maintainer, transactionHash }),
  });

  return body.data;
}

/**
 * Extend a bounty's deadline. `newDeadline` is a Unix timestamp in seconds and
 * must be in the future and later than the current deadline (enforced server-side).
 */
export async function extendDeadline(
  id: string,
  maintainer: string,
  newDeadline: number
): Promise<Bounty> {
  const body = await requestJson<{ data: Bounty }>(`/bounties/${id}/extend-deadline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maintainer, newDeadline }),
  });

  return body.data;
}

export async function listOpenIssues(signal?: AbortSignal): Promise<OpenIssue[]> {
  const body = await requestJson<{ data: OpenIssue[] }>('/open-issues', {
    retry: true,
    retryLabel: 'Loading open issues',
    signal,
  });

  return body.data;
}

export async function exportReleasedPayoutsCsv(): Promise<{
  blob: Blob;
  filename: string;
}> {
  const result = await requestBlob('/bounties/released/export.csv');

  return {
    blob: result.blob,
    filename: result.filename ?? 'released-payouts.csv',
  };
}

export async function getBountyEvents(id: string): Promise<BountyEvent[]> {
  const body = await requestJson<{ data: BountyEvent[] }>(`/bounties/${id}/events`, {
    retry: true,
    retryLabel: 'Loading bounty events',
  });

  return body.data;
}

export async function getMaintainerMetrics(maintainer: string): Promise<MaintainerMetrics> {
  const body = await requestJson<{ data: MaintainerMetrics }>(
    `/maintainers/${maintainer}/metrics`,
    {
      retry: true,
      retryLabel: 'Loading maintainer metrics',
    }
  );

  return body.data;
}

export async function getGlobalMetrics(): Promise<GlobalMetrics> {
  const body = await requestJson<{ data: GlobalMetrics }>('/global-metrics', {
    retry: true,
    retryLabel: 'Loading global metrics',
  });

  return body.data;
}

/**
 * Map a backend bounty status string to the on-chain contract enum.
 * Keeps the frontend aligned with the Soroban ABI: if the contract adds or
 * reorders a variant, the generated enum will change and TypeScript will
 * surface the drift here.
 */
export function toContractBountyStatus(status: Bounty['status']): ContractBountyStatus {
  return frontendStatusToContract(status);
}

/**
 * Human-readable label for a contract error code returned by the backend or
 * indexer. Uses the generated ContractError enum so labels stay in sync.
 */
export function getContractErrorLabel(error: ContractError): string {
  return CONTRACT_ERROR_LABELS[error] ?? 'UnknownContractError';
}

/**
 * Stellar test network configuration for Freighter.
 */
export const STELLAR_NETWORK_PASSPHRASE =
  import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE ?? 'Test SDF Network ; September 2015';

export async function getNotificationPreferences(
  address: string
): Promise<NotificationPreferences> {
  const body = await requestJson<{ data: NotificationPreferences }>(
    `/notification-preferences/${encodeURIComponent(address)}`,
    {
      retry: true,
      retryLabel: 'Loading notification preferences',
    }
  );

  return body.data;
}

export async function updateNotificationPreferences(
  address: string,
  payload: Partial<NotificationPreferences> & {
    email?: string;
    webhookUrl?: string;
    optIn?: boolean;
  }
): Promise<NotificationPreferences> {
  const body = await requestJson<{ data: NotificationPreferences }>(
    `/notification-preferences/${encodeURIComponent(address)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, ...payload }),
      retry: false,
    }
  );

  return body.data;
}
