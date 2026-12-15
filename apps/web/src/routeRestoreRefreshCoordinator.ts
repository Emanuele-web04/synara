import type { OrchestrationReadModel, OrchestrationShellSnapshot } from "@synara/contracts";

export type EmptyRouteRestoreRefreshResult = "restored" | "verified-empty" | "unknown";

type EmptyRouteRestoreRefreshHandler = () => Promise<EmptyRouteRestoreRefreshResult>;

export const EMPTY_ROUTE_PROJECTION_POLL_ATTEMPTS = 12;
export const EMPTY_ROUTE_PROJECTION_POLL_INTERVAL_MS = 500;

let activeEmptyRouteRestoreRefreshHandler: EmptyRouteRestoreRefreshHandler | null = null;
let activeShellSnapshotRefreshHandler: ((minSequence: number) => Promise<boolean>) | null = null;

export function registerShellSnapshotRefresh(
  handler: (minSequence: number) => Promise<boolean>,
): () => void {
  activeShellSnapshotRefreshHandler = handler;
  return () => {
    if (activeShellSnapshotRefreshHandler === handler) activeShellSnapshotRefreshHandler = null;
  };
}

export function requestShellSnapshotRefresh(minSequence: number): Promise<boolean> {
  return activeShellSnapshotRefreshHandler?.(minSequence) ?? Promise.resolve(false);
}

export function registerEmptyRouteRestoreRefresh(
  handler: EmptyRouteRestoreRefreshHandler,
): () => void {
  let inFlight: Promise<EmptyRouteRestoreRefreshResult> | null = null;
  const singleFlightHandler = () => {
    if (inFlight) {
      return inFlight;
    }

    const recovery = Promise.resolve().then(handler);
    const sharedRecovery = recovery.finally(() => {
      if (inFlight === sharedRecovery) {
        inFlight = null;
      }
    });
    inFlight = sharedRecovery;
    return sharedRecovery;
  };

  activeEmptyRouteRestoreRefreshHandler = singleFlightHandler;
  return () => {
    if (activeEmptyRouteRestoreRefreshHandler === singleFlightHandler) {
      activeEmptyRouteRestoreRefreshHandler = null;
    }
  };
}

export function requestEmptyRouteRestoreRefresh(): Promise<EmptyRouteRestoreRefreshResult> {
  return activeEmptyRouteRestoreRefreshHandler?.() ?? Promise.resolve("unknown");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

/** Full projection rebuilds thrash multi-GB state DBs and hold the maintenance lock for minutes, so poll the shell first. */
export async function runEmptyRouteRestoreRefresh(input: {
  readonly getShellSnapshot: () => Promise<OrchestrationShellSnapshot>;
  readonly getSnapshot: () => Promise<OrchestrationReadModel>;
  readonly repairState: () => Promise<OrchestrationReadModel>;
  readonly applyShellSnapshot: (snapshot: OrchestrationShellSnapshot) => boolean;
  readonly hasThreads: () => boolean;
}): Promise<EmptyRouteRestoreRefreshResult> {
  const applyFreshShellSnapshot = async (): Promise<EmptyRouteRestoreRefreshResult> => {
    const snapshot = await input.getShellSnapshot();
    const accepted = input.applyShellSnapshot(snapshot);
    if (input.hasThreads()) return "restored";
    return accepted && snapshot.emptyThreadShellVerified === true ? "verified-empty" : "unknown";
  };

  for (let attempt = 0; attempt < EMPTY_ROUTE_PROJECTION_POLL_ATTEMPTS; attempt += 1) {
    const result = await applyFreshShellSnapshot();
    if (result !== "unknown") {
      return result;
    }

    if (attempt + 1 < EMPTY_ROUTE_PROJECTION_POLL_ATTEMPTS) {
      await delay(EMPTY_ROUTE_PROJECTION_POLL_INTERVAL_MS);
    }
  }

  // Applying the full projection would bypass EventRouter's shell sequence fence; re-read the shell instead.
  const readModel = await input.getSnapshot();
  if (readModel.threads.length > 0) {
    return await applyFreshShellSnapshot();
  }

  // Repair's returned read model has no EventRouter shell fence; ignore it and consume a fresh shell snapshot.
  await input.repairState();
  return await applyFreshShellSnapshot();
}
