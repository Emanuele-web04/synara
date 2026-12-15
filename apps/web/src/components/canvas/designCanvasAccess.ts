// FILE: designCanvasAccess.ts
// Purpose: The web's read of whether this host serves the design canvas (Synara Pro).
// Layer: Canvas UI support
// Exports: DesignCanvasAccessState, designCanvasAccessFromConfig, useDesignCanvasAccess

import type { ServerConfig } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";

/**
 * "granted": the host serves the canvas. "locked": it refuses every canvas RPC until the
 * signed-in account has Synara Pro. "pending": the host's config has not loaded yet, so
 * nothing canvas-related shows, locked or not.
 */
export type DesignCanvasAccessState = "granted" | "locked" | "pending";

/**
 * The server decides (it refuses the RPCs, the event stream and the agent tools without
 * Pro); this only chooses what to show. A server older than the Pro gate sends no access
 * and reads as locked: missing data never unlocks anything.
 */
export function designCanvasAccessFromConfig(
  config: Pick<ServerConfig, "designCanvas"> | undefined,
): DesignCanvasAccessState {
  if (config === undefined) return "pending";
  return config.designCanvas?.access === "granted" ? "granted" : "locked";
}

/**
 * This host's canvas access, from `server.getConfig`; the server pushes a config update when
 * Pro is confirmed or lost, and the root route refetches the config on it.
 */
export function useDesignCanvasAccess(): DesignCanvasAccessState {
  const { data } = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => designCanvasAccessFromConfig(config),
  });
  return data ?? "pending";
}
