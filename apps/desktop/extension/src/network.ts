// FILE: extension/src/network.ts
// Purpose: The worker's bounded view of what a tab's requests did, for the agent's
//          failing-request tool. Kept in the browser because the events arrive there:
//          pushing every request over the relay would copy the person's traffic.
// Layer: Synara Browser extension

/** Newest last; the oldest is dropped when a busy page outgrows the bound. */
export const NETWORK_LIMIT = 200;

const REDACTED = "redacted";
const MAX_URL_LENGTH = 300;
// A value longer than this is far more likely to be a credential than content.
const LONG_VALUE = 32;
const TOKEN_KEY =
  /(?:^|[_.-])(?:access|auth|bearer|code|id|jwt|key|nonce|otp|pass|password|secret|session|sig|signature|token)(?:$|[_.-])/i;

export interface NetworkRequestSummary {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly failure?: string;
  readonly durationMs: number;
}

interface NetworkRecord {
  method: string;
  url: string;
  status?: number;
  failure?: string;
  startedAt: number;
  finishedAt?: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * A URL is the only part of the request the agent may see. Query values that name
 * a credential, and values long enough to be one, are replaced; the fragment is
 * dropped along with user information. Only web URLs are returned.
 */
export function redactUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return REDACTED;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return REDACTED;
  parsed.username = "";
  parsed.password = "";
  // Iterate over a copy because set() removes duplicates from the live iterator.
  for (const [key, value] of new URLSearchParams(parsed.searchParams)) {
    if (TOKEN_KEY.test(key) || value.length >= LONG_VALUE) parsed.searchParams.set(key, REDACTED);
  }
  parsed.hash = "";
  const text = parsed.toString();
  return text.length > MAX_URL_LENGTH ? `${text.slice(0, MAX_URL_LENGTH)}…` : text;
}

export class NetworkLog {
  private readonly byTab = new Map<number, Map<string, NetworkRecord>>();

  record(tabId: number, method: string, params: Record<string, unknown>): void {
    const requestId = typeof params.requestId === "string" ? params.requestId : undefined;
    if (!requestId) return;
    let records = this.byTab.get(tabId);
    if (!records) {
      records = new Map<string, NetworkRecord>();
      this.byTab.set(tabId, records);
    }
    if (method === "Network.requestWillBeSent") {
      const request = asRecord(params.request);
      if (records.size >= NETWORK_LIMIT) {
        const oldest = records.keys().next().value;
        if (oldest !== undefined) records.delete(oldest);
      }
      records.set(requestId, {
        method: typeof request.method === "string" ? request.method : "GET",
        url: redactUrl(typeof request.url === "string" ? request.url : ""),
        startedAt: Date.now(),
      });
      return;
    }
    const record = records.get(requestId);
    if (!record) return;
    if (method === "Network.responseReceived") {
      const response = asRecord(params.response);
      if (typeof response.status === "number") record.status = response.status;
      // A redirect answers under its final URL: report where it landed.
      if (typeof response.url === "string") record.url = redactUrl(response.url);
    } else if (method === "Network.loadingFailed") {
      record.failure =
        typeof params.errorText === "string" ? params.errorText.slice(0, 120) : "failed";
    } else if (method === "Network.loadingFinished") {
      record.finishedAt = Date.now();
    }
  }

  summarize(tabId: number, limit: unknown, failedOnly: unknown): NetworkRequestSummary[] {
    const wanted =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.max(1, Math.min(NETWORK_LIMIT, Math.floor(limit)))
        : 50;
    const records = [...(this.byTab.get(tabId)?.values() ?? [])];
    const now = Date.now();
    return records
      .filter(
        (record) =>
          failedOnly !== true ||
          record.failure !== undefined ||
          (record.status !== undefined && record.status >= 400),
      )
      .slice(-wanted)
      .map((record) => ({
        method: record.method,
        url: record.url,
        ...(record.status === undefined ? {} : { status: record.status }),
        ...(record.failure === undefined ? {} : { failure: record.failure }),
        durationMs: Math.max(0, (record.finishedAt ?? now) - record.startedAt),
      }));
  }

  forget(tabId: number): void {
    this.byTab.delete(tabId);
  }
}
