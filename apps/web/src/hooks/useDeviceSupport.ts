import { useQuery } from "@tanstack/react-query";

import { serverEnvironmentQueryOptions } from "~/lib/serverReactQuery";

/** Simulator support follows the server's platform (its Xcode), not the browser's; false until resolved avoids add-menu flicker. */
export function useDeviceSupport(): boolean {
  const environmentQuery = useQuery(serverEnvironmentQueryOptions());
  return environmentQuery.data?.platform.os === "darwin";
}
