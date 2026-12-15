// FILE: extension/src/network.test.ts
// Purpose: What the failing-request tool may show: enough of a request to explain a
//          broken page, and never a credential riding in the query string.
// Layer: Synara Browser extension

import { describe, expect, it } from "vitest";

import { NETWORK_LIMIT, NetworkLog, redactUrl } from "./network";

describe("redactUrl", () => {
  it("replaces values whose name looks like a credential", () => {
    expect(redactUrl("https://example.test/cb?access_token=abc&state=xyz")).toBe(
      "https://example.test/cb?access_token=redacted&state=xyz",
    );
    expect(redactUrl("https://example.test/reset?session=1&code=2")).toBe(
      "https://example.test/reset?session=redacted&code=redacted",
    );
  });

  it("replaces a value long enough to be a credential under an innocent name", () => {
    const token = "a".repeat(40);
    expect(redactUrl(`https://example.test/x?q=${token}`)).toBe(
      "https://example.test/x?q=redacted",
    );
  });

  it("keeps ordinary query values and drops the fragment", () => {
    expect(redactUrl("https://example.test/search?q=shoes&page=2#top")).toBe(
      "https://example.test/search?q=shoes&page=2",
    );
  });

  it("removes user information, repeated secrets and non-web addresses", () => {
    expect(redactUrl(`https://john:secret@example.test/?q=a&q=${"x".repeat(40)}`)).toBe(
      "https://example.test/?q=redacted",
    );
    expect(redactUrl("not-a-url")).toBe("redacted");
    expect(redactUrl("data:text/plain,secret")).toBe("redacted");
  });
});

describe("NetworkLog", () => {
  const begin = (log: NetworkLog, requestId: string, method: string, url: string) =>
    log.record(1, "Network.requestWillBeSent", {
      requestId,
      request: { method, url },
    });

  it("reports size and response metadata without headers or request bodies", () => {
    const log = new NetworkLog();
    const requestId = "api";
    log.record(1, "Network.requestWillBeSent", {
      requestId,
      type: "Fetch",
      request: { url: "https://example.test", method: "POST", postData: "private" },
    });
    expect(log.quiet(1)).toBe(false);
    log.record(1, "Network.responseReceived", {
      requestId,
      response: {
        headers: { authorization: "private" },
        mimeType: "application/json",
        fromDiskCache: false,
      },
    });
    log.record(1, "Network.loadingFinished", { requestId, encodedDataLength: 15 });
    const records = log.summarize(1, 10, false);
    expect(records).toMatchObject([
      { resourceType: "Fetch", mimeType: "application/json", bytes: 15, fromCache: false },
    ]);
    expect(JSON.stringify(records)).not.toContain("private");
    log.forget(1);
    expect(log.quiet(1)).toBe(true);
  });
  it("summarises a request with its status, failure and duration", () => {
    const log = new NetworkLog();
    begin(log, "1", "GET", "https://example.test/ok");
    log.record(1, "Network.responseReceived", { requestId: "1", response: { status: 200 } });
    log.record(1, "Network.loadingFinished", { requestId: "1" });
    begin(log, "2", "POST", "https://example.test/api?token=secret");
    log.record(1, "Network.loadingFailed", { requestId: "2", errorText: "net::ERR_ABORTED" });
    const requests = log.summarize(1, 10, false);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ method: "GET", status: 200 });
    expect(requests[1]).toMatchObject({
      method: "POST",
      url: "https://example.test/api?token=redacted",
      failure: "net::ERR_ABORTED",
    });
    expect(requests[1]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("filters to failures and 4xx/5xx answers", () => {
    const log = new NetworkLog();
    begin(log, "3", "GET", "https://example.test/missing");
    log.record(1, "Network.responseReceived", { requestId: "3", response: { status: 404 } });
    begin(log, "4", "GET", "https://example.test/fine");
    log.record(1, "Network.responseReceived", { requestId: "4", response: { status: 200 } });
    expect(log.summarize(1, 10, true)).toEqual([
      expect.objectContaining({ status: 404, url: "https://example.test/missing" }),
    ]);
  });

  it("returns the newest requests and drops the oldest past the bound", () => {
    const log = new NetworkLog();
    for (let index = 0; index < NETWORK_LIMIT + 5; index += 1) {
      begin(log, `bulk-${index}`, "GET", `https://example.test/item-${index}`);
    }
    const all = log.summarize(1, NETWORK_LIMIT, false);
    expect(all.length).toBeLessThanOrEqual(NETWORK_LIMIT);
    expect(all.at(-1)?.url).toBe(`https://example.test/item-${NETWORK_LIMIT + 4}`);
    expect(log.summarize(1, 2, false).map((request) => request.url)).toEqual([
      `https://example.test/item-${NETWORK_LIMIT + 3}`,
      `https://example.test/item-${NETWORK_LIMIT + 4}`,
    ]);
  });

  it("forgets a closed tab", () => {
    const log = new NetworkLog();
    begin(log, "5", "GET", "https://example.test/closed");
    log.forget(1);
    expect(log.summarize(1, 10, false)).toEqual([]);
  });
});
