// FILE: agentGateway/browserExtensionTools.test.ts
// Purpose: The server-side gate on Synara Browser: without Synara Pro the tools
//          withhold themselves and never touch the host, and with it every call
//          reaches the desktop relay once, with the thread the caller owns.
// Layer: Agent gateway

import { ThreadId } from "@synara/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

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
import { makeBrowserExtensionTools } from "./browserExtensionTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

const context = {
  callerSessionKey: "session-key",
  callerThreadId: "thread-1",
  callerProvider: "codex",
} as unknown as ToolContext;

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

afterEach(() => {
  registerProEntitlement(undefined);
  delete process.env[BROWSER_EXTENSION_OPT_IN_ENV];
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
    process.env[BROWSER_EXTENSION_OPT_IN_ENV] = "1";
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
