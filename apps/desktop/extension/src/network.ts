// FILE: extension/src/network.ts
// Purpose: The worker's bounded view of what a tab's requests did, for the agent's
//          failing-request tool. Kept in the browser because the events arrive there:
//          pushing every request over the relay would copy the person's traffic.
// Layer: Synara Browser extension

import { redactBrowserExtensionUrl } from "@synara/shared/browserExtensionTools";

/** Newest last; the oldest is dropped when a busy page outgrows the bound. */
export const NETWORK_LIMIT = 200;

const MAX_URL_LENGTH = 300;

interface NetworkDetails {
  resourceType?: string;
  mimeType?: string;
  bytes?: number;
  fromCache?: boolean;
}
export interface NetworkRequestSummary extends NetworkDetails {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly failure?: string;
  readonly durationMs: number;
}

interface NetworkRecord extends NetworkDetails {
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
  const text = redactBrowserExtensionUrl(raw);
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
        ...(typeof params.type === "string" ? { resourceType: params.type.slice(0, 50) } : {}),
        startedAt: Date.now(),
      });
      return;
    }
    const record = records.get(requestId);
    if (!record) return;
    if (method === "Network.responseReceived") {
      const response = asRecord(params.response);
      if (typeof response.mimeType === "string")
        record.mimeType = response.mimeType.split(";")[0]!.slice(0, 100);
      if (typeof response.fromDiskCache === "boolean") record.fromCache = response.fromDiskCache;
      if (typeof response.status === "number") record.status = response.status;
      // A redirect answers under its final URL: report where it landed.
      if (typeof response.url === "string") record.url = redactUrl(response.url);
    } else if (method === "Network.loadingFailed") {
      record.finishedAt = Date.now();
      record.failure =
        typeof params.errorText === "string" ? params.errorText.slice(0, 120) : "failed";
    } else if (method === "Network.loadingFinished") {
      if (typeof params.encodedDataLength === "number") record.bytes = params.encodedDataLength;
      record.finishedAt = Date.now();
    }
  }

  quiet(tabId: number) {
    const now = Date.now();
    for (const request of this.byTab.get(tabId)?.values() ?? []) {
      if (
        request.finishedAt === undefined
          ? now - request.startedAt < 1000
          : now - request.finishedAt < 65
      )
        return false;
    }
    return true;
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
        ...(record.resourceType === undefined ? {} : { resourceType: record.resourceType }),
        ...(record.mimeType === undefined ? {} : { mimeType: record.mimeType }),
        ...(record.bytes === undefined ? {} : { bytes: record.bytes }),
        ...(record.fromCache === undefined ? {} : { fromCache: record.fromCache }),
        durationMs: Math.max(0, (record.finishedAt ?? now) - record.startedAt),
      }));
  }

  forget(tabId: number): void {
    this.byTab.delete(tabId);
  }
}
