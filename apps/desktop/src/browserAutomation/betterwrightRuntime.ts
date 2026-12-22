import type { BetterWright, CredentialVault } from "betterwright";
import { BrowserAutomationErrorMessages } from "@synara/contracts";
import type { WebContents } from "electron";
import { getBetterwrightNetworkGuard } from "./betterwrightNetworkGuard";
import { synaraHostTarget } from "./betterwrightHostTarget";
import type { BrowserAutomationVisibleRuntime } from "../browserManager";
import { BrowserAutomationHostError } from "./hostErrors";
import { describeBetterwrightFailure } from "./betterwrightFailure";

export interface BetterwrightRunOptions {
  readonly home: string;
  readonly contents: WebContents;
  readonly code: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly vault?: CredentialVault;
  readonly uploadFiles?: readonly string[];
  readonly expectAgentInput?: BrowserAutomationVisibleRuntime["expectAgentInput"];
}

export async function runBetterwright<T>(options: BetterwrightRunOptions): Promise<T> {
  options.signal.throwIfAborted();
  const throttled = options.contents.getBackgroundThrottling();
  // Locator stability checks need animation frames even when the native view is parked; restore idle throttling after drain.
  if (throttled) options.contents.setBackgroundThrottling(false);
  try {
    return await runConnectedBetterwright<T>(options);
  } finally {
    if (throttled && !options.contents.isDestroyed()) {
      options.contents.setBackgroundThrottling(true);
    }
  }
}

async function runConnectedBetterwright<T>(options: BetterwrightRunOptions): Promise<T> {
  const hostTarget = synaraHostTarget(options.contents, {
    uploadFiles: options.uploadFiles,
    expectAgentInput: options.expectAgentInput,
    signal: options.signal,
  });
  let onAbortRace: (() => void) | undefined;
  const aborting = new Promise<never>((_, reject) => {
    onAbortRace = () => reject(options.signal.reason ?? new Error("Browser run cancelled."));
    options.signal.addEventListener("abort", onAbortRace, { once: true });
  });
  let browser: BetterWright | undefined;
  let stopping: Promise<void> | undefined;
  const stop = (cancel: boolean): Promise<void> => {
    stopping ??= Promise.allSettled([hostTarget.revokeAll(cancel), browser?.close()]).then(
      (results) => {
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      },
    );
    return stopping;
  };
  const onAbort = () => {
    void stop(true).catch(() => {});
  };
  options.signal.addEventListener("abort", onAbort, { once: true });
  let executionSettled = false;
  try {
    options.signal.throwIfAborted();
    const { BetterWright } = await import("betterwright");
    browser = new BetterWright({
      home: options.home,
      hostTarget,
      ...(options.uploadFiles ? { hostUploadFiles: options.uploadFiles } : {}),
      downloadPolicy: "deny",
      vault: options.vault ?? false,
      credentialCapture: false,
      headless: false,
      adBlock: false,
      parkBackgroundPages: false,
      policy: getBetterwrightNetworkGuard(options.contents.session).policy,
    });
    const result = await Promise.race([
      browser.run<T>(options.code, {
        timeout: options.timeoutMs / 1000,
        signal: options.signal,
        automaticUI: false,
      }),
      aborting,
    ]);
    options.signal.throwIfAborted();
    executionSettled = result.ok || result.executionSettled === true;
    if (!result.ok) {
      const credentialTarget =
        typeof result.error === "string" &&
        /^credential form (?:not-found:|ambiguous:|detection found no password field\.|submit detection failed:)/u.test(
          result.error,
        );
      if (
        credentialTarget ||
        result.error === BrowserAutomationErrorMessages.BrowserCredentialUseUnavailable
      ) {
        throw new BrowserAutomationHostError({
          code: credentialTarget
            ? "BrowserCredentialTargetRequired"
            : "BrowserCredentialUseUnavailable",
          retryable: false,
          phase: "evaluate",
          effectMayHaveCommitted: true,
        });
      }
      const failure = describeBetterwrightFailure(result.error);
      throw new BrowserAutomationHostError({
        code: failure.code,
        retryable: false,
        phase: "evaluate",
        effectMayHaveCommitted: true,
        cause: failure.cause,
      });
    }
    return result.result as T;
  } finally {
    if (onAbortRace) options.signal.removeEventListener("abort", onAbortRace);
    options.signal.removeEventListener("abort", onAbort);
    await stop(!executionSettled);
  }
}
