import { useQuery } from "@tanstack/react-query";
import { useProvisionComputer } from "~/hooks/useProvisionComputer";
import { useRefreshOnWindowReturn } from "~/hooks/useRefreshOnWindowReturn";
import {
  computerStatusQueryOptions,
  COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS,
} from "~/lib/serverReactQuery";
import { computerStatusNeedsSetup, resolveComputerAvailabilityView } from "../ComputerPanel.logic";
import type {
  ComputerBuildSignature,
  ComputerPermission,
  ComputerStatusResult,
} from "@synara/contracts";
import { computerStaleGrantAdvice, listComputerPermissions } from "@synara/shared/computerGrants";

import { ComputerActionCard } from "./ComputerActionCard";
import { useTranslation } from "~/i18n";

export function ComputerSetupRequiredCard({
  missing,
  buildSignature,
  bundleId,
  computerControlReady,
  status,
  statusError,
  isPending = false,
  textFontSizePx,
  metaFontSizePx,
  onSetUp,
  onRecheck,
}: {
  readonly missing?: readonly ComputerPermission[];
  readonly buildSignature?: ComputerBuildSignature;
  readonly bundleId?: string;
  // Live setup state, derived from the desktop's current availability rather
  // than remembered from a button press: once the grants land — including when
  // the user simply allows the dialog macOS already showed — the card flips to a
  // confirmation instead of offering a button that would do nothing.
  readonly computerControlReady?: boolean;
  readonly status?: ComputerStatusResult;
  readonly statusError?: string;
  readonly isPending?: boolean;
  readonly textFontSizePx?: number;
  readonly metaFontSizePx?: number;
  readonly onSetUp?: () => void;
  readonly onRecheck?: () => void;
}) {
  const { t } = useTranslation();

  const ready =
    !statusError &&
    (status
      ? status.availability.kind === "available" &&
        status.health.status === "connected" &&
        !computerStatusNeedsSetup(status)
      : computerControlReady === true);
  const availability = status?.availability;
  const livePermission = availability?.kind === "permission-required" ? availability : undefined;
  const currentMissing = statusError
    ? []
    : status
      ? (livePermission?.missing ?? [])
      : (missing ?? []);
  const missingLabels = listComputerPermissions(currentMissing);
  const currentSignature = status ? livePermission?.buildSignature : buildSignature;
  const currentBundleId = status ? livePermission?.bundleId : bundleId;
  const availabilityView = status
    ? resolveComputerAvailabilityView(status.availability, status.health)
    : undefined;
  const title = statusError
    ? t("computer:computerStatusIsUnavailable")
    : ready
      ? t("computer:computerControlIsReady")
      : missingLabels
        ? t("computer:computerControlNeeds", { value0: missingLabels })
        : (availabilityView?.title ?? t("computer:computerControlNeedsSetup"));
  const description = statusError
    ? statusError
    : ready
      ? t("computer:sendAMessageAndTheAgentWillPickUp")
      : missingLabels
        ? t("computer:chooseSetUpToRequestMissingPermissionsOrOpen")
        : (availabilityView?.description ??
          t("computer:chooseSetUpToCheckPermissionsAndPrepareComputer"));
  const canSetUp =
    !ready &&
    !statusError &&
    availability?.kind !== "unsupported-platform" &&
    status?.provisionable !== false;
  const staleGrantAdvice =
    !ready && currentSignature
      ? computerStaleGrantAdvice(currentMissing, currentSignature, currentBundleId)
      : null;
  return (
    <ComputerActionCard
      tone={statusError ? "error" : ready ? "success" : "warning"}
      title={title}
      textFontSizePx={textFontSizePx}
      metaFontSizePx={metaFontSizePx}
      action={
        onSetUp && canSetUp
          ? {
              label: isPending ? t("computer:settingUp") : t("computer:setUp"),
              disabled: isPending,
              onClick: onSetUp,
            }
          : statusError && onRecheck
            ? { label: t("computer:recheck"), onClick: onRecheck }
            : undefined
      }
    >
      <p>{description}</p>
      {staleGrantAdvice ? <p>{staleGrantAdvice}</p> : null}
    </ComputerActionCard>
  );
}

export function ConnectedComputerSetupRequiredCard(
  props: Parameters<typeof ComputerSetupRequiredCard>[0],
) {
  const statusQuery = useQuery({
    ...computerStatusQueryOptions(),
    refetchInterval: COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS,
  });
  const status = statusQuery.data;
  useRefreshOnWindowReturn(() => statusQuery.refetch({ cancelRefetch: false }));
  const missing = status
    ? status.availability.kind === "permission-required"
      ? status.availability.missing
      : []
    : props.missing;
  const setup = useProvisionComputer({
    ...(missing ? { missing } : {}),
    notify: true,
  });
  return (
    <div className="space-y-2">
      <ComputerSetupRequiredCard
        {...props}
        {...(status ? { status } : {})}
        {...(statusQuery.isError
          ? {
              statusError:
                statusQuery.error instanceof Error && statusQuery.error.message
                  ? statusQuery.error.message
                  : "Could not check computer access. Try again.",
            }
          : {})}
        isPending={setup.isPending}
        onSetUp={setup.provision}
        onRecheck={() => void statusQuery.refetch()}
      />
    </div>
  );
}
