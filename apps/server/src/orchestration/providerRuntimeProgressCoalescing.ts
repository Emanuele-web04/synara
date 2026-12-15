import { isToolLifecycleItemType, type ProviderRuntimeEvent } from "@synara/contracts";

export const PROVIDER_RUNTIME_PROGRESS_WINDOW_MS = 50;

/** Only complete snapshots qualify; task.progress can append phases or reasoning sections, so it stays lossless. */
export function providerRuntimeProgressKey(event: ProviderRuntimeEvent): string | undefined {
  let identity: string | undefined;
  switch (event.type) {
    case "turn.diff.updated":
      identity = event.turnId;
      break;
    case "tool.progress":
      identity = event.payload.toolUseId;
      break;
    case "item.updated":
      if (
        event.payload.status !== "inProgress" ||
        !isToolLifecycleItemType(event.payload.itemType) ||
        event.payload.itemType === "collab_agent_tool_call"
      )
        return undefined;
      identity = event.itemId;
      break;
    default:
      return undefined;
  }
  if (!identity) return undefined;
  return JSON.stringify([
    event.provider,
    event.providerInstanceId ?? null,
    event.lifecycleGeneration ?? null,
    event.threadId,
    event.turnId ?? null,
    event.providerRefs?.providerThreadId ?? null,
    event.type,
    identity,
  ]);
}

export function providerRuntimeCommandProgressKey(event: ProviderRuntimeEvent): string | undefined {
  const isCommand =
    (event.type === "item.updated" && event.payload.itemType === "command_execution") ||
    (event.provider === "claudeAgent" &&
      event.type === "tool.progress" &&
      event.payload.toolName === "Bash");
  return isCommand && event.turnId !== undefined ? providerRuntimeProgressKey(event) : undefined;
}

function closesTurnDiffRun(event: ProviderRuntimeEvent): boolean {
  return (
    event.type === "turn.completed" ||
    event.type === "turn.aborted" ||
    event.type === "session.exited" ||
    event.type === "runtime.error"
  );
}

/** Keep the newest snapshot per identity in each thread's run; survivors keep global order and callers still ACK every raw row. */
export function coalesceProviderRuntimeProgress<A extends { readonly event: ProviderRuntimeEvent }>(
  page: ReadonlyArray<A>,
): ReadonlyArray<A> {
  const retained = new Set<A>();
  const latestByThread = new Map<string, Map<string, A>>();
  const latestTurnDiffByThread = new Map<string, Map<string, A>>();
  for (const row of page) {
    const key = providerRuntimeProgressKey(row.event);
    if (row.event.type === "turn.diff.updated" && key !== undefined) {
      let latestDiff = latestTurnDiffByThread.get(row.event.threadId);
      if (latestDiff === undefined) {
        latestDiff = new Map();
        latestTurnDiffByThread.set(row.event.threadId, latestDiff);
      }
      const previous = latestDiff.get(key);
      if (previous !== undefined) retained.delete(previous);
      latestDiff.set(key, row);
      retained.add(row);
      continue;
    }
    if (closesTurnDiffRun(row.event)) latestTurnDiffByThread.get(row.event.threadId)?.clear();
    let latest = latestByThread.get(row.event.threadId);
    if (key === undefined) {
      latest?.clear();
    } else {
      if (latest === undefined) {
        latest = new Map();
        latestByThread.set(row.event.threadId, latest);
      }
      const previous = latest.get(key);
      if (previous !== undefined) retained.delete(previous);
      latest.set(key, row);
    }
    retained.add(row);
  }
  return page.filter((row) => retained.has(row));
}
