// FILE: hostConnectivitySupervisor.ts
// Purpose: Keep host connectivity (connector, mint gateway, ssh-forward
//          listener) in step with the account credentials file for the
//          lifetime of the server, instead of reading the file once at boot.
// Layer: server host connectivity
//
// Why: sign-in links this machine as a host and writes the host fields to the
// credentials file while the server is already running. Reading the file only
// at boot meant a freshly linked host did not start the connector until the next
// restart, and an unlinked one kept its connector running. The supervisor
// watches the file and (re)starts connectivity whenever the linked-host
// identity changes, so "signed in" and "reachable" happen in the same moment.

import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

import { accountCredentialsPath, readAccountFile, type StoredAccountFile } from "./accountAuth";
import { findAccountApiError } from "./accountRefusal";
import { exponentialBackoffMs, jitterMs } from "./backoff";

/** Retries after repeated account refusals to start back off up to this. */
const REFUSED_START_RETRY_MAX_MS = 5 * 60_000;

/** The fields whose change means "a different host link": restart on any of them. */
export function hostLinkKey(file: StoredAccountFile | undefined): string | undefined {
  // A changed session owner invalidates stale host fields just like an unlink.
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
  /** A new root restarts the listener; leaf renewal preserves existing streams. */
  readonly tlsIdentityPath?: string;
  /** Starts connectivity for the link currently on disk; resolves to its stop. */
  readonly start: () => Promise<() => void | Promise<void>>;
  readonly log?: (message: string, detail?: Record<string, unknown>) => void;
  /** Coalesces the burst of events an atomic rename produces. */
  readonly debounceMs?: number;
  /** Safety net for platforms where fs.watch drops events. */
  readonly pollIntervalMs?: number;
}

export interface HostConnectivitySupervisor {
  /** Re-reads the file now; useful after a write the caller made itself. */
  readonly reconcile: () => Promise<void>;
  /** Ends a refusal backoff early, at most once per poll interval; otherwise does nothing. */
  readonly wakeAfterRefusal: () => void;
  readonly stop: () => Promise<void>;
}

/**
 * Starts connectivity for the link on disk, then keeps it matched to the file.
 * A change to the link identity stops the running instance and starts a new
 * one; a file with no link stops it; a rewrite that leaves the link alone
 * (token refresh, discoverability acknowledgement) is ignored.
 */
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
  // The account refusing a link (403) does not change between polls or with a
  // token renewal, so the same link retries only after a jittered backoff. A
  // changed link retries at once.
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
  // Reconciliations are serialized: a change that lands while one is in
  // flight queues exactly one more pass, which reads the newest file state.
  let inFlight: Promise<void> | undefined;
  let pending = false;

  const stopActive = async () => {
    const stop = activeStop;
    // Preserve ownership on failure: a replacement must not outlive an unproven teardown.
    await stop?.();
    activeStop = undefined;
    activeKey = undefined;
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
    // An unlinked host can still have a refusal timer even with no active connector.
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
      // Shutdown waits for this pass and owns any late connector. Keep its
      // stop handle until teardown succeeds, including on a subsequent retry.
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
        // One, two, four… poll intervals apart, never further apart than the cap.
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
        // An unchanged subscription is an expected pause. Keep checking for access
        // on the usual schedule without logging the same refusal every time.
        if (subscriptionRequired) {
          if (!alreadyReported) log("Host connectivity paused. A remote subscription is required.");
          return;
        }
      } else clearRefusal();
      // Leave activeKey unset so the next change (or poll) tries again.
      log("Host connectivity did not start.", { error: String(error) });
    }
  };

  const reconcile = (): Promise<void> => {
    if (inFlight) {
      pending = true;
      return inFlight;
    }
    inFlight = (async () => {
      // `pending` and `stopped` flip from outside this loop, across awaits.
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
    // Watch the directory, not the file: the file is replaced by rename on
    // every write, and a watcher on the old inode would go quiet.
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
    } catch {
      /* Polling still observes root creation and loss. */
    }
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
      // However often billing is read, a still-refused host retries at most once per interval.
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
