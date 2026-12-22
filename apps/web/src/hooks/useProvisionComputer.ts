import type { ComputerPermission, ComputerProvisionResult } from "@synara/contracts";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";

import { toastManager } from "~/components/ui/toast";
import {
  computerProvisionErrorToast,
  computerProvisionNote,
  computerProvisionOutcome,
  computerProvisionResultToast,
  computerProvisionStartToast,
} from "~/lib/computerProvisioning";
import { provisionComputer, serverQueryKeys } from "~/lib/serverReactQuery";

const COMPUTER_PROVISION_MUTATION_KEY = ["computer", "provision"] as const;

export interface UseProvisionComputerResult {
  readonly provision: () => void;
  readonly isPending: boolean;
  readonly note: string | undefined;
}

export function useProvisionComputer(options?: {
  readonly missing?: readonly ComputerPermission[];
  readonly notify?: boolean;
  readonly onReady?: (result: ComputerProvisionResult) => void;
}): UseProvisionComputerResult {
  const notify = options?.notify ?? false;
  const missing = options?.missing;
  const onReady = options?.onReady;
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationKey: COMPUTER_PROVISION_MUTATION_KEY,
    mutationFn: provisionComputer,
    onSuccess: (result) => {
      // Legacy setup returns its final status; the native guide also pushes later grants.
      if (globalThis.window?.desktopBridge?.appSnap) {
        // Native setup can advance while the initiating RPC returns; do not overwrite a newer grant push with its earlier snapshot.
        void queryClient.invalidateQueries({ queryKey: serverQueryKeys.computerStatus() });
      } else {
        queryClient.setQueryData(serverQueryKeys.computerStatus(), result.status);
      }
      if (
        notify &&
        (!globalThis.window?.desktopBridge?.appSnap || computerProvisionOutcome(result) === "ready")
      )
        toastManager.add(computerProvisionResultToast(result));
      if (computerProvisionOutcome(result) === "ready") onReady?.(result);
    },
    onError: (error: unknown) => {
      if (notify) toastManager.add(computerProvisionErrorToast(error));
    },
  });

  const isPending = useIsMutating({ mutationKey: COMPUTER_PROVISION_MUTATION_KEY }) > 0;
  const { mutate } = mutation;
  const provision = () => {
    // React Query runs a second mutation over the first; a second provision would re-enter the installer and re-arm the permission prompt.
    if (queryClient.isMutating({ mutationKey: COMPUTER_PROVISION_MUTATION_KEY }) > 0) return;
    if (notify) toastManager.add(computerProvisionStartToast(missing));
    mutate();
  };

  return {
    provision,
    isPending,
    note: computerProvisionNote({
      isPending,
      ...(missing ? { missing } : {}),
      error: mutation.error,
      result: globalThis.window?.desktopBridge?.appSnap ? undefined : mutation.data,
    }),
  };
}
