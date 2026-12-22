import type { ServerConfig } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";

export type DesignCanvasAccessState = "granted" | "locked" | "pending";

/** The server enforces Pro; this only picks what to show, and missing access reads as locked. */
export function designCanvasAccessFromConfig(
  config: Pick<ServerConfig, "designCanvas"> | undefined,
): DesignCanvasAccessState {
  if (config === undefined) return "pending";
  return config.designCanvas?.access === "granted" ? "granted" : "locked";
}

export function useDesignCanvasAccess(): DesignCanvasAccessState {
  const { data } = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => designCanvasAccessFromConfig(config),
  });
  return data ?? "pending";
}
