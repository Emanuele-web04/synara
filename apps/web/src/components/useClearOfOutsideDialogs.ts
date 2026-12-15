import { useQuery } from "@tanstack/react-query";

import { useAccount } from "~/hooks/useAccount";
import { shouldPromptForDiscoverability } from "~/lib/hosts/enrollment";
import { remoteHostEnrollmentQueryOptions } from "~/lib/hosts/queries";

export function useClearOfOutsideDialogs(wanted: boolean): boolean {
  const account = useAccount();
  const signedIn = account.status?.state === "signed-in";
  const enrollment = useQuery({
    ...remoteHostEnrollmentQueryOptions({ enabled: wanted && signedIn }),
    select: (data) => shouldPromptForDiscoverability(data).prompt,
  });
  if (!wanted || account.statusQuery.isPending) return false;
  if (!signedIn) return true;
  return enrollment.data === undefined ? enrollment.isError : !enrollment.data;
}
