// Reading computer status can start the macOS helper and show a permission dialog, so this only reads the cache and never fetches.

import type { ComputerStatusResult } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";

import { computerStatusQueryOptions } from "~/lib/serverReactQuery";

export function useCachedComputerStatus(): ComputerStatusResult | undefined {
  return useQuery({ ...computerStatusQueryOptions(), enabled: false }).data;
}
