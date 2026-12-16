import { outboundHttp } from "@synara/shared/outboundHttp";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SecretChecks, readCheckTarget } from "./secretChecks.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context: ToolContext = {
  principal: {
    kind: "provider-session",
    sessionKey: "session",
    threadId: "thread",
    provider: "codex",
    turnId: "turn",
  },
  callerThreadLabel: null,
  callerProvider: "codex",
  callerCapabilities: new Set(["thread:write"]),
  jsonRpcRequestId: 1,
  callerThreadId: "thread",
  callerSessionKey: "session",
  callerTurnId: "turn",
  assertCallerTurnActive: () => Effect.void,
};
const key = "fixture-api-credential";
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("secret references", () => {
  it.each([
    ["openai", "https://api.openai.com/v1/models"],
    ["anthropic", "https://api.anthropic.com/v1/models"],
    ["github", "https://api.github.com/user"],
  ] as const)("consumes one %s authorization, returning only the status", async (target, url) => {
    const checks = new SecretChecks();
    const secretRef = checks.authorize(context, target, key);
    const http = vi.spyOn(outboundHttp, "request").mockResolvedValue({
      status: 403,
      headers: new Headers({ private: key }),
      body: new TextEncoder().encode(key),
      url,
    });
    for (const caller of [
      { callerThreadId: "other" },
      { callerSessionKey: "another" },
      { callerTurnId: "next" },
    ]) {
      await expect(
        Effect.runPromise(checks.run({ secretRef }, { ...context, ...caller })),
      ).rejects.toThrow(/unavailable/);
    }
    for (const extra of [
      { target: "github" },
      { delivery: "file" },
      { url: "https://example.com" },
    ]) {
      await expect(Effect.runPromise(checks.run({ secretRef, ...extra }, context))).rejects.toThrow(
        /only secretRef/,
      );
    }
    expect(http).not.toHaveBeenCalled();
    const run = () => Effect.runPromise(checks.run({ secretRef }, context));
    const attempts = await Promise.allSettled([run(), run()]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(JSON.stringify(attempts)).not.toContain(key);
    const success = attempts.find((a) => a.status === "fulfilled");
    const content = success?.value.content[0];
    expect(content?.type === "text" && JSON.parse(content.text)).toEqual({
      target,
      httpStatus: 403,
    });
    expect(http).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url,
        method: "GET",
        headers: expect.objectContaining(
          target === "anthropic" ? { "x-api-key": key } : { Authorization: "Bearer " + key },
        ),
        policy: expect.objectContaining({
          maxRedirects: 0,
          allowedOrigins: [new URL(url).origin],
          requirePublicAddress: true,
        }),
      }),
    );
  });

  it("drops expired and cancelled checks without sending the credential", async () => {
    const checks = new SecretChecks();
    const http = vi.spyOn(outboundHttp, "request").mockRejectedValue(new Error(key));
    const run = (secretRef: string) => Effect.runPromise(checks.run({ secretRef }, context));
    const cancelled = checks.authorize(context, "github", key);
    checks.cancel("thread");
    await expect(run(cancelled)).rejects.toThrow(/unavailable/);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const expired = checks.authorize(context, "github", key);
    vi.advanceTimersByTime(600_000);
    await expect(run(expired)).rejects.toThrow(/unavailable/);
    expect(http).not.toHaveBeenCalled();
    const failed = checks.authorize(context, "github", key);
    await expect(run(failed)).rejects.toThrow(/check failed/);
    await expect(run(failed)).rejects.toThrow(/unavailable/);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("never downgrades invalid checks to files", () => {
    for (const args of [
      { target: "__proto__" },
      { target: "https://example.com" },
      { delivery: "secretRef" },
      { target: "github", delivery: "file" },
      { delivery: "other" },
    ]) {
      expect(() => readCheckTarget(args)).toThrow();
    }
  });
});
