import { t } from "~/i18n";
import { isBetaFeatureOn } from "~/betaFeatures";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
  type ProviderKind,
  type ServerProviderStatus,
} from "@synara/contracts";
import type { ProviderInstanceOption } from "../appSettings";
import { isProviderKind } from "../providerOrdering";

export interface ProviderSendAvailability {
  readonly provider: ProviderKind;
  readonly status: ServerProviderStatus | null;
  readonly usable: boolean;
  readonly unavailableReason: string;
}

export type ProviderStatusRefresh = () => Promise<
  readonly ServerProviderStatus[] | null | undefined
>;

export function normalizeCustomBinaryPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeProviderStatusForLocalConfig(input: {
  provider: ProviderKind;
  status: ServerProviderStatus | null | undefined;
  customBinaryPath?: string | null | undefined;
  confirmedCustomBinaryPath?: string | null | undefined;
  disabled?: boolean | undefined;
}): ServerProviderStatus | null {
  const status = input.status ?? null;
  if (!status) {
    return null;
  }
  if (input.disabled) {
    return {
      ...status,
      provider: input.provider,
      enabled: false,
      status: "warning",
      available: false,
      authStatus: "unknown",
      checkedAt: status.checkedAt,
      message: t("settings:providerDisabledReason"),
    };
  }

  if (status.enabled === false) {
    return status;
  }

  const customBinaryPath = normalizeCustomBinaryPath(input.customBinaryPath);
  if (!customBinaryPath) {
    return status;
  }

  if (normalizeCustomBinaryPath(status.autoRuntimeModeBinaryPath) === customBinaryPath) {
    return status;
  }

  const {
    supportsAutoRuntimeMode: _staleAutoSupport,
    autoRuntimeModeBinaryPath: _staleAutoBinaryPath,
    availability: _staleAvailability,
    unavailableReason: _staleUnavailableReason,
    ...statusWithoutStaleAutoCapability
  } = status;

  if (status.available || status.authStatus !== "unknown") {
    return statusWithoutStaleAutoCapability;
  }

  if (normalizeCustomBinaryPath(input.confirmedCustomBinaryPath) === customBinaryPath) {
    // Only the exact path used by a successful session can suppress the warning.
    const { message: _message, ...confirmedStatus } = statusWithoutStaleAutoCapability;
    return {
      ...confirmedStatus,
      available: true,
      ...(_staleAvailability !== undefined ? { availability: "available" as const } : {}),
      status: "ready",
    };
  }

  return {
    ...statusWithoutStaleAutoCapability,
    available: true,
    ...(_staleAvailability !== undefined ? { availability: "available" as const } : {}),
    status: "warning",
    message: t("settings:providerCustomBinaryReason", {
      provider: PROVIDER_DISPLAY_NAMES[input.provider],
    }),
  };
}

export function providerStatusInstanceKey(
  status: Pick<ServerProviderStatus, "provider" | "instanceId">,
): ProviderInstanceId {
  return status.instanceId ?? status.provider;
}

export function providerStatusesByInstance(
  statuses: readonly ServerProviderStatus[],
): Map<string, ServerProviderStatus> {
  return new Map(statuses.map((status) => [providerStatusInstanceKey(status), status]));
}

export function isProviderUsable(status: ServerProviderStatus | null | undefined): boolean {
  if (!status) {
    return false;
  }
  return status.enabled !== false && status.available && status.authStatus !== "unauthenticated";
}

export function providerUnavailableReason(status: ServerProviderStatus | null | undefined): string {
  if (!status) {
    return t("settings:providerStatusLoading");
  }
  const providerLabelFallback = isProviderKind(status.provider)
    ? PROVIDER_DISPLAY_NAMES[status.provider]
    : status.provider;
  const providerLabel = status.displayName?.trim() || providerLabelFallback || status.provider;
  if (status.authStatus === "unauthenticated") {
    return t("settings:providerNotAuthenticated", { provider: providerLabel });
  }
  if (!status.available) {
    return status.message ?? t("settings:providerUnavailableNow", { provider: providerLabel });
  }
  return status.message ?? t("settings:providerLimitedNow", { provider: providerLabel });
}

export function findProviderStatus(
  statuses: readonly ServerProviderStatus[],
  provider: ProviderKind,
  instanceId?: ProviderInstanceId | null | undefined,
): ServerProviderStatus | null {
  if (instanceId) {
    return (
      statuses.find(
        (status) =>
          (status.driver ?? status.provider) === provider &&
          (status.instanceId ?? status.provider) === instanceId,
      ) ?? null
    );
  }
  return statuses.find((status) => (status.driver ?? status.provider) === provider) ?? null;
}

export function findUsableProviderStatus(
  statuses: readonly ServerProviderStatus[],
  provider: ProviderKind,
  preferredInstanceId: ProviderInstanceId = provider,
  configuredInstances?: readonly Pick<
    ProviderInstanceOption,
    "instanceId" | "provider" | "enabled"
  >[],
): ServerProviderStatus | null {
  const usable = statuses.filter(
    (status) =>
      (status.driver ?? status.provider) === provider &&
      isProviderUsable(status) &&
      (!configuredInstances ||
        configuredInstances.some(
          (instance) =>
            instance.enabled &&
            instance.provider === provider &&
            instance.instanceId === providerStatusInstanceKey(status),
        )),
  );
  return findProviderStatus(usable, provider, preferredInstanceId) ?? usable[0] ?? null;
}

const providerForStatus = (status: ServerProviderStatus): ProviderKind | null => {
  const driver = status.driver ?? status.provider;
  return isProviderKind(driver) ? driver : null;
};

export function resolveAvailableProviderPreference(input: {
  readonly preferredProvider: ProviderKind;
  readonly statuses: readonly ServerProviderStatus[];
  readonly providerOrder?: readonly ProviderKind[];
  readonly hiddenProviders?: readonly ProviderKind[];
  readonly isProviderEnabled?: (provider: ProviderKind) => boolean;
}): ProviderKind {
  const isProviderEnabled = input.isProviderEnabled ?? isBetaFeatureOn;
  const preferredProvider = isProviderEnabled(input.preferredProvider)
    ? input.preferredProvider
    : "codex";
  const statuses = input.statuses.filter((status) => {
    const provider = providerForStatus(status);
    return provider === null || isProviderEnabled(provider);
  });
  if (statuses.length === 0) {
    return preferredProvider;
  }

  if (findUsableProviderStatus(statuses, preferredProvider)) {
    return preferredProvider;
  }

  const hiddenProviders = new Set(input.hiddenProviders ?? []);
  const providerOrder = input.providerOrder ?? [];
  const orderedStatuses = statuses.toSorted((left, right) => {
    const leftProvider = providerForStatus(left);
    const rightProvider = providerForStatus(right);
    const leftIndex = leftProvider ? providerOrder.indexOf(leftProvider) : -1;
    const rightIndex = rightProvider ? providerOrder.indexOf(rightProvider) : -1;
    const normalizedLeft = leftIndex >= 0 ? leftIndex : Number.MAX_SAFE_INTEGER;
    const normalizedRight = rightIndex >= 0 ? rightIndex : Number.MAX_SAFE_INTEGER;
    return normalizedLeft - normalizedRight;
  });
  const visibleInstalled = orderedStatuses.filter((status) => {
    const provider = providerForStatus(status);
    return (
      status.enabled !== false &&
      status.available &&
      provider !== null &&
      !hiddenProviders.has(provider)
    );
  });
  const installed =
    visibleInstalled.length > 0
      ? visibleInstalled
      : orderedStatuses.filter(
          (status) =>
            status.enabled !== false && status.available && providerForStatus(status) !== null,
        );

  // An unknown-auth CLI may still hard-fail at session start, so it is only a fallback when nothing authenticated exists.
  const preferredInstalled =
    installed.find((status) => status.authStatus === "authenticated") ??
    installed.find((status) => status.authStatus !== "unauthenticated") ??
    installed[0];
  return (preferredInstalled ? providerForStatus(preferredInstalled) : null) ?? preferredProvider;
}

export function resolveUnsentComposerProvider(input: {
  readonly explicitProvider: ProviderKind | null;
  readonly threadProvider: ProviderKind | null;
  readonly defaultProvider: ProviderKind;
  readonly statuses: readonly ServerProviderStatus[];
  readonly providerOrder?: readonly ProviderKind[];
  readonly hiddenProviders?: readonly ProviderKind[];
  readonly isProviderEnabled?: (provider: ProviderKind) => boolean;
}): ProviderKind {
  const isProviderEnabled = input.isProviderEnabled ?? isBetaFeatureOn;
  const explicitProvider =
    input.explicitProvider && isProviderEnabled(input.explicitProvider)
      ? input.explicitProvider
      : null;
  const threadProvider =
    input.threadProvider && isProviderEnabled(input.threadProvider) ? input.threadProvider : null;
  const defaultProvider = isProviderEnabled(input.defaultProvider)
    ? input.defaultProvider
    : "codex";
  return (
    explicitProvider ??
    resolveAvailableProviderPreference({
      preferredProvider: threadProvider ?? defaultProvider,
      statuses: input.statuses,
      isProviderEnabled,
      ...(input.providerOrder ? { providerOrder: input.providerOrder } : {}),
      ...(input.hiddenProviders ? { hiddenProviders: input.hiddenProviders } : {}),
    })
  );
}

export interface VoiceTranscriptionTarget {
  readonly instanceId: ProviderInstanceId;
  readonly status: ServerProviderStatus;
}

// Status-only identities are ignored because they can outlive a removed or disabled account.
export function resolveVoiceTranscriptionTarget(input: {
  readonly statuses: readonly ServerProviderStatus[];
  readonly providerInstances: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly provider: ProviderKind;
    readonly enabled: boolean;
    readonly isDefault: boolean;
  }>;
  readonly selectedProvider: ProviderKind;
  readonly selectedProviderInstanceId: ProviderInstanceId;
}): VoiceTranscriptionTarget | null {
  const statusByInstanceId = new Map<ProviderInstanceId, ServerProviderStatus>();
  for (const status of input.statuses) {
    if ((status.driver ?? status.provider) !== "codex") {
      continue;
    }
    statusByInstanceId.set(providerStatusInstanceKey(status), status);
  }

  const orderedInstanceIds = input.providerInstances
    .filter((instance) => instance.provider === "codex" && instance.enabled)
    .toSorted((left, right) => {
      if (left.isDefault !== right.isDefault) {
        return left.isDefault ? -1 : 1;
      }
      return String(left.instanceId).localeCompare(String(right.instanceId));
    })
    .map((instance) => instance.instanceId);

  if (input.selectedProvider === "codex") {
    const selectedIndex = orderedInstanceIds.indexOf(input.selectedProviderInstanceId);
    if (selectedIndex >= 0) {
      orderedInstanceIds.splice(selectedIndex, 1);
      orderedInstanceIds.unshift(input.selectedProviderInstanceId);
    }
  }

  const isUsableVoiceStatus = (instanceId: ProviderInstanceId): boolean => {
    const status = statusByInstanceId.get(instanceId);
    return isProviderUsable(status);
  };
  const capableInstanceId = orderedInstanceIds.find((instanceId) => {
    const status = statusByInstanceId.get(instanceId);
    return isUsableVoiceStatus(instanceId) && status?.voiceTranscriptionAvailable === true;
  });
  const fallbackInstanceId =
    capableInstanceId ?? orderedInstanceIds.find((instanceId) => isUsableVoiceStatus(instanceId));
  if (!fallbackInstanceId) {
    return null;
  }
  const status = statusByInstanceId.get(fallbackInstanceId);
  return status ? { instanceId: fallbackInstanceId, status } : null;
}

export function resolveProviderSendAvailability(input: {
  readonly provider: ProviderKind;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly statuses: readonly ServerProviderStatus[];
}): ProviderSendAvailability {
  const status = findProviderStatus(input.statuses, input.provider, input.instanceId);
  return {
    provider: input.provider,
    status,
    usable: isProviderUsable(status),
    unavailableReason: providerUnavailableReason(status),
  };
}

function shouldRefreshBeforeBlocking(status: ServerProviderStatus | null): boolean {
  return !status || !status.available || status.authStatus === "unauthenticated";
}

export async function resolveProviderSendAvailabilityWithRefresh(input: {
  readonly provider: ProviderKind;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly statuses: readonly ServerProviderStatus[];
  readonly refreshStatuses: ProviderStatusRefresh;
}): Promise<ProviderSendAvailability> {
  const initial = resolveProviderSendAvailability(input);
  if (initial.usable || !shouldRefreshBeforeBlocking(initial.status)) {
    return initial;
  }

  let refreshedStatuses: readonly ServerProviderStatus[] | null | undefined;
  try {
    refreshedStatuses = await input.refreshStatuses();
  } catch {
    refreshedStatuses = null;
  }
  if (!refreshedStatuses) {
    return initial;
  }

  return resolveProviderSendAvailability({
    provider: input.provider,
    ...(input.instanceId ? { instanceId: input.instanceId } : {}),
    statuses: refreshedStatuses,
  });
}
