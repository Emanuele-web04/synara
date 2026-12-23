import type { Swarm } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";

import { swarmRefetchInterval } from "./swarmCard.logic";

export type SwarmAction = "approve" | "dismiss" | "stop";

const swarmQueryKey = (swarmId: string) => ["swarm", swarmId] as const;

function runSwarmAction(swarmId: string, action: SwarmAction): Promise<Swarm> {
  const { swarms } = ensureNativeApi();
  if (action === "stop") return swarms.stop({ swarmId });
  return swarms.resolve({
    swarmId,
    resolution: action === "approve" ? "approved" : "dismissed",
  });
}

export function useSwarm(swarmId: string) {
  const client = useQueryClient();
  const queryKey = swarmQueryKey(swarmId);
  const query = useQuery({
    queryKey,
    queryFn: () => ensureNativeApi().swarms.get({ swarmId }),
    refetchInterval: (current) => swarmRefetchInterval(current.state.data),
    retry: false,
  });
  const action = useMutation({
    mutationFn: (next: SwarmAction) => runSwarmAction(swarmId, next),
    onSuccess: (swarm) => client.setQueryData(queryKey, swarm),
    onError: () => client.invalidateQueries({ queryKey }),
  });
  return { query, action };
}
