// Fetchers must never throw; one that redeems a refresh token itself must write the rotated pair back to the CLI's store.

import type {
  ProviderInstanceId,
  ProviderKind,
  ServerProviderUsageSnapshot,
} from "@synara/contracts";

export interface ProviderUsageContext {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly nowMs: number;
  readonly claudeBinaryPath?: string;
  readonly codexBinaryPath?: string;
  readonly antigravityBinaryPath?: string;
  readonly instanceId?: ProviderInstanceId;
  readonly workingDirectory?: string;
  readonly projectRoot?: string;
  readonly isolateCredentials?: boolean;
  readonly localUsageHomePath?: string;
  readonly skipLocalUsage?: boolean;
  readonly disableResetCredits?: boolean;
}

export interface ProviderUsageFetcher {
  readonly provider: ProviderKind;
  readonly retainSnapshot?: false;
  readonly cacheKey?: (ctx: ProviderUsageContext) => Promise<string | null>;
  readonly recoveryIdentity?: (ctx: ProviderUsageContext) => Promise<string | null>;
  fetch(ctx: ProviderUsageContext): Promise<ServerProviderUsageSnapshot>;
}
