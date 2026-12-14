// FILE: providerUsage/http.ts
// Purpose: Bounded JSON helper for provider usage, backed by the pinned outbound authority.

import { decodeOutboundJson, outboundHttp } from "@synara/shared/outboundHttp";

export interface FetchJsonResult {
  readonly status: number;
  readonly ok: boolean;
  readonly json: unknown;
  readonly headers: Headers;
}

const DEFAULT_TIMEOUT_MS = 10_000;

// Usage reads are plain promises that no request owns. One that was still in flight kept
// a backend that was asked to quit alive until the provider answered, up to the deadline
// above. Only reads are cancelled: a token refresh is a POST, and a refresh the
// provider has already accepted must still be received and stored.
let usageReadController = new AbortController();

export function providerUsageReadSignal(): AbortSignal {
  return usageReadController.signal;
}

/** Server shutdown: cancels in-flight usage reads and refuses new ones. */
export function stopProviderUsageReads(): void {
  usageReadController.abort();
}

/** Server start: allows usage reads again in a process where an earlier server stopped them. */
export function resumeProviderUsageReads(): void {
  if (usageReadController.signal.aborted) {
    usageReadController = new AbortController();
  }
}

export async function fetchJson(input: {
  service: string;
  url: string;
  allowedOrigins: ReadonlyArray<string>;
  method?: "GET" | "POST";
  /** Some providers use POST for read-only RPCs. Never opt in a token refresh. */
  readOnly?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
  /** How to encode `body`: JSON (default) or application/x-www-form-urlencoded (OAuth endpoints). */
  bodyFormat?: "json" | "form";
  timeoutMs?: number;
  allowLoopbackHttp?: boolean;
}): Promise<FetchJsonResult> {
  const encodedBody =
    input.body === undefined
      ? undefined
      : input.bodyFormat === "form"
        ? new URLSearchParams(input.body as Record<string, string>).toString()
        : JSON.stringify(input.body);
  const method = input.method ?? "GET";
  const response = await outboundHttp.request({
    policy: {
      service: input.service,
      allowedOrigins: input.allowedOrigins,
      timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRequestBytes: 64 * 1024,
      maxResponseBytes: 1024 * 1024,
      maxRedirects: 0,
      maxConcurrent: 4,
      maxQueued: 8,
      requirePublicAddress: true,
      // Fake-ip DNS proxies resolve the hard-coded provider origins these calls
      // are pinned to into the RFC 2544 benchmark range.
      allowBenchmarkAddressRange: true,
      ...(input.allowLoopbackHttp === true ? { allowLoopbackHttp: true } : {}),
    },
    url: input.url,
    method,
    headers: input.headers,
    ...(method === "GET" || input.readOnly ? { signal: usageReadController.signal } : {}),
    ...(encodedBody === undefined ? {} : { body: encodedBody }),
  });

  let json: unknown = null;
  try {
    json = decodeOutboundJson(response, { maxDepth: 32, maxNodes: 100_000 });
  } catch {
    json = null;
  }

  return {
    status: response.status,
    ok: response.status >= 200 && response.status < 300,
    json,
    headers: response.headers,
  };
}

/**
 * Provider backends reject the access token once it is stale; treat that as "needs re-auth".
 * Check `isEdgeBlockedResponse` first: a CDN 403 is not a token rejection.
 */
export function isAuthFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * Cloudflare (in front of api.anthropic.com and chatgpt.com) sometimes answers a healthy,
 * authenticated request with an HTML 403 block/challenge page. That is transient and unrelated to
 * the token, so it must not trigger refresh, re-auth, or credential fallthrough. A JSON 403 from
 * the provider itself is still an auth failure.
 */
export function isEdgeBlockedResponse(
  result: Pick<FetchJsonResult, "status" | "json" | "headers">,
): boolean {
  if (result.status !== 403) {
    return false;
  }
  if (result.headers.has("cf-mitigated")) {
    return true;
  }
  if (/\btext\/html\b/iu.test(result.headers.get("content-type") ?? "")) {
    return true;
  }
  return result.json === null && /cloudflare/iu.test(result.headers.get("server") ?? "");
}

/** The backend is throttling requests; callers should back off rather than blank the usage panel. */
export function isRateLimitStatus(status: number): boolean {
  return status === 429;
}

/**
 * Parse an HTTP `Retry-After` header into a positive delay in ms, honoring both the delta-seconds
 * (`"120"`) and HTTP-date (`"Wed, 21 Oct 2026 07:28:00 GMT"`) forms. Returns undefined when the
 * header is absent, malformed, or already in the past so callers can fall back to a default backoff.
 */
export function parseRetryAfterMs(headers: Headers, nowMs: number): number | undefined {
  const raw = headers.get("retry-after");
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^\d+$/u.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1000;
    return milliseconds > 0 && Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
  }
  // HTTP-date values begin with a weekday name. Reject alternate JavaScript number spellings
  // before Date.parse can reinterpret values such as `1.5` or `+10` as implementation-defined dates.
  if (/^[+\-.\d]/u.test(trimmed)) {
    return undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - nowMs;
    return delta > 0 ? delta : undefined;
  }
  return undefined;
}
