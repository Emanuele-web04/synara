import { lazyModule } from "../lazyModule.ts";

export type ClaudeAgentSdkModule = typeof import("@anthropic-ai/claude-agent-sdk");

/** Lazy import: an eager load costs ~26ms on every boot, even boots that never touch Claude. */
export const loadClaudeAgentSdk: () => Promise<ClaudeAgentSdkModule> = lazyModule(
  () => import("@anthropic-ai/claude-agent-sdk"),
);
