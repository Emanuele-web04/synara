import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

import { accountCredentialsPath, readAccountFile, type StoredAccountFile } from "./accountAuth";
import { findAccountApiError } from "./accountRefusal";
import { exponentialBackoffMs, jitterMs } from "./backoff";

const REFUSED_START_RETRY_MAX_MS = 5 * 60_000;

export function hostLinkKey(file: StoredAccountFile | undefined): string | undefined {
  if (
    !file?.hostId ||
    !file.hostOwnerUserId ||
    file.hostKeyGeneration === undefined ||
    (file.userId !== undefined && file.userId !== file.hostOwnerUserId)
  ) {
    return undefined;
  }
  return JSON.stringify([
    file.accountUrl,
    file.hostId,
    file.hostOwnerUserId,
    file.hostKeyGeneration,
    file.organizationId ?? null,
  ]);
}

export interface HostConnectivitySupervisorOptions {
  readonly baseDir: string;
  readonly tlsIdentityPath?: string;
  readonly start: () => Promise<() => void | Promise<void>>;
  readonly log?: (message: string, detail?: Record<string, unknown>) => void;
  readonly debounceMs?: number;
  readonly pollIntervalMs?: number;
}

export interface HostConnectivitySupervisor {
  readonly reconcile: () => Promise<void>;
  readonly wakeAfterRefusal: () => void;
  readonly stop: () => Promise<void>;
}

export async function superviseHostConnectivity(
  options: HostConnectivitySupervisorOptions,
): Promise<HostConnectivitySupervisor> {
  const log = options.log ?? (() => {});
  const debounceMs = options.debounceMs ?? 250;
  const pollIntervalMs = options.pollIntervalMs ?? 60_000;
  const credentialsFile = path.basename(accountCredentialsPath(options.baseDir));

  let activeKey: string | undefined;
  let activeStop: (() => void | Promise<void>) | undefined;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let refused:
    | { key: string; starts: number; retryAt: number; subscriptionRequired: boolean }
    | undefined;
  let refusalRetry: ReturnType<typeof setTimeout> | undefined;
  let lastWakeAt = Number.NEGATIVE_INFINITY;
  const clearRefusal = () => {
    refused = undefined;
    if (refusalRetry) clearTimeout(refusalRetry);
    refusalRetry = undefined;
  };
  let inFlight: Promise<void> | undefined;
  let pending = false;

  const stopActive = async () => {
    const stop = activeStop;
    // A connector being torn down no longer serves its link, even when the teardown fails.
    activeKey = undefined;
    // Preserve ownership on failure: a replacement must not outlive an unproven teardown.
    await stop?.();
    activeStop = undefined;
  };

  const reconcileOnce = async () => {
    const linkKey = hostLinkKey(await readAccountFile(options.baseDir));
    let rootKey = "";
    if (options.tlsIdentityPath) {
      try {
        const identity = JSON.parse(
          await fs.promises.readFile(options.tlsIdentityPath, "utf8"),
        ) as { rootCertificate: string };
        rootKey = createHash("sha256").update(identity.rootCertificate).digest("hex");
      } catch {
        rootKey = "unavailable";
      }
    }
    const key = linkKey ? `${linkKey}:${rootKey}` : undefined;
    if (stopped || (key !== undefined && key === activeKey)) return;
    if (key !== undefined && refused?.key === key && performance.now() < refused.retryAt) return;
    if (activeStop) {
      log(
        key
          ? "Host link changed; restarting host connectivity."
          : "Host unlinked; stopping host connectivity.",
      );
      await stopActive();
      if (stopped) return;
    }
    if (!key) {
      clearRefusal();
      return;
    }
    try {
      const stop = await options.start();
      clearRefusal();
      // Shutdown waits for this pass and owns any late connector; keep its stop handle until teardown succeeds, including on retry.
      activeStop = stop;
      if (stopped) return;
      activeKey = key;
      log("Host connectivity started.");
    } catch (error) {
      if (stopped) return;
      const refusal = findAccountApiError(error);
      if (refusal?.status === 403) {
        const subscriptionRequired = refusal.code === "subscription_required";
        const alreadyReported = refused?.key === key && refused.subscriptionRequired;
        const starts = refused?.key === key ? refused.starts + 1 : 1;
        const delay = jitterMs(
          exponentialBackoffMs(starts, pollIntervalMs, REFUSED_START_RETRY_MAX_MS),
        );
        clearRefusal();
        refused = { key, starts, retryAt: performance.now() + delay, subscriptionRequired };
        refusalRetry = setTimeout(() => {
          refusalRetry = undefined;
          void reconcile().catch(() =>
            log("Host connectivity reconciliation failed; teardown remains pending."),
          );
        }, delay);
        refusalRetry.unref();
        if (subscriptionRequired) {
          if (!alreadyReported) log("Host connectivity paused. A remote subscription is required.");
          return;
        }
      } else clearRefusal();
      log("Host connectivity did not start.", { error: String(error) });
    }
  };

  const reconcile = (): Promise<void> => {
    if (inFlight) {
      pending = true;
      return inFlight;
    }
    inFlight = (async () => {
      while (true) {
        pending = false;
        await reconcileOnce();
        if (!pending || stopped) break;
      }
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };

  let debounce: NodeJS.Timeout | undefined;
  const scheduleReconcile = () => {
    if (stopped) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = undefined;
      void reconcile().catch(() =>
        log("Host connectivity reconciliation failed; teardown remains pending."),
      );
    }, debounceMs);
  };

  let watcher: fs.FSWatcher | undefined;
  try {
    // Watch the directory, not the file: the file is replaced by rename on every write, so a watcher on the old inode goes quiet.
    watcher = fs.watch(options.baseDir, { persistent: false }, (_event, filename) => {
      if (!filename || filename.toString() === credentialsFile) scheduleReconcile();
    });
    watcher.on("error", (error) => {
      log("Credentials watcher failed; falling back to polling.", { error: String(error) });
      watcher?.close();
      watcher = undefined;
    });
  } catch (error) {
    log("Credentials watcher unavailable; falling back to polling.", { error: String(error) });
  }
  let identityWatcher: fs.FSWatcher | undefined;
  if (options.tlsIdentityPath) {
    try {
      const identityFile = path.basename(options.tlsIdentityPath);
      identityWatcher = fs.watch(
        path.dirname(options.tlsIdentityPath),
        { persistent: false },
        (_event, filename) => {
          if (!filename || filename.toString() === identityFile) scheduleReconcile();
        },
      );
      identityWatcher.on("error", () => {
        identityWatcher?.close();
        identityWatcher = undefined;
      });
    } catch {}
  }
  const poll = setInterval(
    () =>
      void reconcile().catch(() =>
        log("Host connectivity reconciliation failed; teardown remains pending."),
      ),
    pollIntervalMs,
  );
  poll.unref();

  await reconcile();

  return {
    reconcile,
    wakeAfterRefusal: () => {
      if (stopped || !refused || performance.now() - lastWakeAt < pollIntervalMs) return;
      lastWakeAt = performance.now();
      refused = { ...refused, retryAt: 0 };
      void reconcile().catch(() =>
        log("Host connectivity reconciliation failed; teardown remains pending."),
      );
    },
    stop: async () => {
      stopped = true;
      if (debounce) clearTimeout(debounce);
      clearRefusal();
      clearInterval(poll);
      watcher?.close();
      identityWatcher?.close();
      stopping ??= Promise.resolve(inFlight)
        .then(stopActive)
        .finally(() => {
          stopping = undefined;
        });
      await stopping;
    },
  };
}
