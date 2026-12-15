// FILE: agentGateway/browserExtensionTools.test.ts
// Purpose: The server-side gate on Synara Browser: without Synara Pro the tools
//          withhold themselves and never touch the host, and with it every call
//          reaches the desktop relay once, with the thread the caller owns.
// Layer: Agent gateway

import { ThreadId } from "@synara/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

import type {
  BrowserAutomationHostShape,
  BrowserExtensionHostCall,
} from "../browserAutomation/Services/BrowserAutomationHost.ts";
import { BrowserHostRpcError } from "../browserAutomation/browserHostRpcClient.ts";
import {
  BROWSER_EXTENSION_OPT_IN_ENV,
  isBrowserExtensionEnabled,
} from "../browserExtensionAccess.ts";
import { registerProEntitlement, type ProEntitlement } from "../proEntitlementRegistry.ts";
import { makeBrowseTool } from "./browseTool.ts";
import { makeAgentGatewayBrowserTools } from "./browserTools.ts";
import { makeBrowserExtensionTools } from "./browserExtensionTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context: ToolContext = {
  principal: {
    kind: "provider-session",
    sessionKey: "session-key",
    threadId: "thread-1",
    provider: "codex",
    turnId: "turn-1",
  },
  callerThreadLabel: null,
  callerCapabilities: new Set(["browser:control"]),
  assertCallerTurnActive: () => Effect.void,
  callerSessionKey: "session-key",
  callerThreadId: "thread-1",
  callerProvider: "codex",
  callerTurnId: "turn-1",
  jsonRpcRequestId: 1,
};

function pro(entitlement: ProEntitlement): void {
  registerProEntitlement({
    current: () => entitlement,
    refresh: async () => undefined,
    signedOut: () => undefined,
    observe: () => undefined,
  });
}

function host(calls: BrowserExtensionHostCall[]): BrowserAutomationHostShape {
  return {
    available: true,
    execute: () => Effect.fail(new BrowserHostRpcError("unavailable", "not used")),
    executeExtension: (input) => {
      calls.push(input);
      return Effect.succeed({ tabId: 7, url: "https://example.test/", title: "Example" });
    },
  };
}

beforeEach(() => {
  vi.stubEnv(BROWSER_EXTENSION_OPT_IN_ENV, undefined);
});
afterEach(() => {
  registerProEntitlement(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Synara Browser entitlement", () => {
  it("withholds every tool when the account holds no Pro", () => {
    pro({ pro: false, reason: "not-subscribed", validUntil: null });
    const calls: BrowserExtensionHostCall[] = [];
    const tools = makeBrowserExtensionTools(host(calls));
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const refusal = tool.unavailable?.() ?? null;
      expect(refusal).not.toBeNull();
      expect((refusal as { code?: string }).code).toBe("browser_extension_pro_required");
    }
    expect(isBrowserExtensionEnabled()).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("offers the tools once the host confirms Pro, and routes a call to the relay", async () => {
    pro({ pro: true, reason: "pro", validUntil: null });
    const calls: BrowserExtensionHostCall[] = [];
    const tools = makeBrowserExtensionTools(host(calls));
    for (const tool of tools) expect(tool.unavailable?.() ?? null).toBeNull();

    const open = tools.find((tool) => tool.definition.name === "synara_browser_open");
    expect(open).toBeDefined();
    const result = await Effect.runPromise(
      open!.handler({ url: "https://example.test/" }, context),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe("synara_browser_open");
    expect(calls[0]?.threadId).toBe(ThreadId.makeUnsafe("thread-1"));
    expect(calls[0]?.arguments).toEqual({ url: "https://example.test/" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.["tabId"]).toBe(7);
  });

  it("lets a development host opt in without an account", () => {
    vi.stubEnv(BROWSER_EXTENSION_OPT_IN_ENV, "1");
    expect(isBrowserExtensionEnabled()).toBe(true);
    const tools = makeBrowserExtensionTools(host([]));
    for (const tool of tools) expect(tool.unavailable?.() ?? null).toBeNull();
  });

  it("answers a disconnected browser with the pairing step, never a silent failure", async () => {
    pro({ pro: true, reason: "pro", validUntil: null });
    const tools = makeBrowserExtensionTools({
      available: true,
      execute: () => Effect.fail(new BrowserHostRpcError("unavailable", "not used")),
      executeExtension: () =>
        Effect.fail(
          new BrowserHostRpcError("remote", "Not paired", {
            code: "ExtensionNotConnected",
            message: "The Synara Browser extension is not connected.",
          }),
        ),
    });
    const status = tools.find((tool) => tool.definition.name === "synara_browser_read");
    const result = await Effect.runPromise(status!.handler({}, context));
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(String((result.content[0] as { text: string }).text)).toContain("pair Synara Browser");
  });

  it("says the feature needs the desktop app when the relay is absent", async () => {
    pro({ pro: true, reason: "pro", validUntil: null });
    const tools = makeBrowserExtensionTools({
      available: false,
      execute: () => Effect.fail(new BrowserHostRpcError("unavailable", "not used")),
    });
    const open = tools.find((tool) => tool.definition.name === "synara_browser_open");
    const result = await Effect.runPromise(
      open!.handler({ url: "https://example.test/" }, context),
    );
    expect(result.isError).toBe(true);
    expect(String((result.content[0] as { text: string }).text)).toContain("desktop app");
  });
});

describe("paired argument validation", () => {
  it.each([
    ["click", { tabId: 1, x: 12 }],
    ["click", { tabId: 1, x: 12, y: 1, ref: "button" }],
    ["fill", { tabId: 1, fields: { email: 4 } }],
    ["select", { tabId: 1, ref: "c", value: "red", values: ["blue"] }],
    ["execute", { tabId: 1, steps: [{ action: "read", arguments: { tabId: 3 } }] }],
    ["execute", { tabId: 1, steps: [{ action: "eval", arguments: { expression: "1" } }] }],
    ["emulate", { tabId: 1, latitude: 91 }],
    ["recording", { tabId: 1, seconds: 31 }],
    ["click", { tabId: 1, ref: "e1", selector: "button" }],
    ["click", { tabId: 1, ref: 123, text: "Send" }],
    ["type", { text: "x", selector: "input", submit: "true" }],
    ["upload_file", { selector: "input", paths: ["file.txt"] }],
    ["upload_file", { tabId: 1, ref: "e2", paths: ["file.txt", null] }],
    ["open", { url: null }],
    ["close", { tabId: 0 }],
    ["handoff", { timeoutMs: 1800001 }],
    ["read", { textOffset: -1 }],
  ] as const)("refuses malformed %s calls before host dispatch", async (op, args) => {
    const calls: BrowserExtensionHostCall[] = [];
    const tool = makeBrowserExtensionTools(host(calls)).find(
      (t) => t.definition.name === `synara_browser_${op}`,
    )!;
    expect((await Effect.runPromise(tool.handler(args, context))).isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
  it("allows the full advertised handoff with time for the reply", async () => {
    const calls: BrowserExtensionHostCall[] = [];
    const tool = makeBrowserExtensionTools(host(calls)).find(
      (t) => t.definition.name === "synara_browser_handoff",
    )!;
    await Effect.runPromise(tool.handler({ tabId: 1, timeoutMs: 1_800_000 }, context));
    expect(calls[0]?.timeoutMs).toBeGreaterThan(1_800_000);
  });
});

describe("synara_browse", () => {
  function setup(failure?: BrowserHostRpcError) {
    const execute = vi.fn<BrowserAutomationHostShape["execute"]>((call) =>
      Effect.succeed({
        tabId: "11111111-1111-4111-8111-111111111111",
        finalUrl: call.arguments.url,
        redirects: [],
        loadState: "domcontentloaded",
        disposition: "created",
      }),
    );
    const executeExtension = vi.fn<NonNullable<BrowserAutomationHostShape["executeExtension"]>>(
      () => (failure ? Effect.fail(failure) : Effect.succeed({ tabId: 7, text: "Private page" })),
    );
    const runtime = { available: true, execute, executeExtension };
    const resolveWorkspaceRoot = vi.fn(() => Effect.succeed("/workspace"));
    const tool = makeBrowseTool(
      makeAgentGatewayBrowserTools(runtime),
      makeBrowserExtensionTools(runtime, { resolveWorkspaceRoot }),
    );
    const browse = (args: Record<string, unknown>) =>
      Effect.runPromise(tool.handler(args, context));
    return { tool, browse, execute, executeExtension, resolveWorkspaceRoot };
  }

  it("retains the active turn, browser capability and live entitlement checks", () => {
    const { tool } = setup();
    expect(tool.requiresActiveTurn).toBe(true);
    expect(tool.requiredCapability).toBe("browser:control");
    pro({ pro: false, reason: "not-subscribed", validUntil: null });
    expect(tool.unavailable?.()?.code).toBe("browser_extension_pro_required");
    pro({ pro: true, reason: "pro", validUntil: null });
    expect(tool.unavailable?.()).toBeNull();
  });
  it.each([
    "http://example.org/",
    "https://localhost:8080/",
    "https://app.localhost./",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://127.1/",
    "https://10.1.2.3/",
    "https://app.test/",
    "https://dev.internal/",
    "https://printer/",
  ])("keeps %s in Synara", async (url) => {
    const { browse, execute, executeExtension } = setup();
    expect((await browse({ url })).structuredContent).toMatchObject({
      browser: "in-app",
      tools: "browser_*",
    });
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "browser_open", threadId: context.callerThreadId }),
    );
    expect(executeExtension).not.toHaveBeenCalled();
  });
  it.each([
    "https://example.org/",
    "https://localhost.example.org/",
    "https://[2606:4700:4700::1111]/",
  ])("opens and reads %s in one paired call", async (url) => {
    const { browse, execute, executeExtension, resolveWorkspaceRoot } = setup();
    const result = await browse({ url });
    expect(result.structuredContent).toMatchObject({
      browser: "paired",
      tools: "synara_browser_*",
      text: "Private page",
      tabId: 7,
    });
    expect(JSON.stringify(result.content)).not.toContain("Private page");
    expect(executeExtension).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        threadId: context.callerThreadId,
        name: "synara_browser_open",
        arguments: { url, read: true },
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(resolveWorkspaceRoot).not.toHaveBeenCalled();
  });
  it("routes a chosen profile only to the paired tool", async () => {
    const { browse, executeExtension, execute } = setup();
    const url = "https://example.org/";
    await browse({ url, profileId: "work" });
    expect(executeExtension).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ arguments: { url, read: true, profileId: "work" } }),
    );
    expect((await browse({ url: "http://localhost/", profileId: "work" })).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });
  it("honors both explicit choices", async () => {
    const { browse } = setup();
    expect(
      (await browse({ url: "https://example.org/", browser: "in-app" })).structuredContent?.browser,
    ).toBe("in-app");
    expect(
      (await browse({ url: "http://localhost/", browser: "paired" })).structuredContent?.browser,
    ).toBe("paired");
  });
  it.each(["SiteBlocked", "ExtensionNotConnected", "HandoffRequired"])(
    "does not retry in a different browser after %s",
    async (code) => {
      const { browse, execute, executeExtension } = setup(
        new BrowserHostRpcError("remote", "refused", { code }),
      );
      expect((await browse({ url: "https://example.org/" })).isError).toBe(true);
      expect(executeExtension).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it.each([
    { url: "file:///tmp/file" },
    { url: "https://user:pass@example.org/" },
    { url: "https://example.org/", browser: "unknown" },
    { url: "https://example.org/", tabId: 1 },
    {},
  ])("rejects invalid input before either host", async (args) => {
    const { browse, execute, executeExtension } = setup();
    expect((await browse(args)).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(executeExtension).not.toHaveBeenCalled();
  });
});
