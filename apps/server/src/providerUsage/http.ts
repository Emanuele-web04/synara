import { decodeOutboundJson, outboundHttp } from "@synara/shared/outboundHttp";

export interface FetchJsonResult {
  readonly status: number;
  readonly ok: boolean;
  readonly json: unknown;
  readonly headers: Headers;
}

const DEFAULT_TIMEOUT_MS = 10_000;

// Only reads are cancelled: a token refresh is a POST, and one the provider already accepted must still be stored.
let usageReadController = new AbortController();

export function providerUsageReadSignal(): AbortSignal {
  return usageReadController.signal;
}

export function stopProviderUsageReads(): void {
  usageReadController.abort();
}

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
  readOnly?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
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

/** Check isEdgeBlockedResponse first: a CDN 403 is not a token rejection. */
export function isAuthFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/** Cloudflare sometimes answers a healthy request with an HTML 403 challenge: transient, so no refresh or re-auth. */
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

export function isRateLimitStatus(status: number): boolean {
  return status === 429;
}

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
  // Reject number-like strings before Date.parse can read values such as 1.5 or +10 as implementation-defined dates.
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
