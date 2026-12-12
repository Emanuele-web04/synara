import type { BrowserToolName, ProviderKind, ThreadId } from "@synara/contracts";
import { ServiceMap, type Effect } from "effect";

import type { BrowserHostRpcError } from "../browserHostRpcClient.ts";

export interface BrowserAutomationHostCall {
  readonly sessionKey: string;
  readonly provider: ProviderKind;
  readonly threadId: ThreadId;
  readonly name: BrowserToolName;
  readonly arguments: Record<string, unknown>;
  /** Server-resolved authenticated thread workspace. Never accepted from MCP arguments. */
  readonly workspaceRoot?: string;
  readonly timeoutMs: number;
}

/** One `synara_browser_*` call: the person's own browser, through the desktop relay. */
export interface BrowserExtensionHostCall {
  readonly sessionKey: string;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  /** Server-resolved authenticated thread workspace. Never accepted from MCP arguments. */
  readonly workspaceRoot?: string;
  readonly timeoutMs: number;
}

export interface BrowserAutomationHostShape {
  readonly available: boolean;
  readonly execute: (
    input: BrowserAutomationHostCall,
  ) => Effect.Effect<unknown, BrowserHostRpcError>;
  /** Absent on hosts without the extension relay; the tools then answer with that. */
  readonly executeExtension?: (
    input: BrowserExtensionHostCall,
  ) => Effect.Effect<unknown, BrowserHostRpcError>;
}

export class BrowserAutomationHost extends ServiceMap.Service<
  BrowserAutomationHost,
  BrowserAutomationHostShape
>()("synara/browserAutomation/Services/BrowserAutomationHost") {}
