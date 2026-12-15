import type { ProviderKind, ServerProviderStatus } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { getCustomBinaryPathForProvider, useAppSettings } from "~/appSettings";
import {
  findProviderStatus,
  normalizeProviderStatusForLocalConfig,
  providerStatusInstanceKey,
} from "~/lib/providerAvailability";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { isProviderKind } from "~/providerOrdering";
import { VISIBLE_PROVIDER_DESCRIPTORS } from "../betaFeatures";
import {
  classifyProviderSetup,
  summarizeProviderSetup,
  type ProviderSetupState,
  type ProviderSetupSummary,
} from "./logic";
import type { ProviderDetection } from "./useProviderDetection";

const EMPTY_STATUSES: readonly ServerProviderStatus[] = [];

export interface ProviderSetupRow {
  readonly descriptor: (typeof VISIBLE_PROVIDER_DESCRIPTORS)[number];
  readonly status: ServerProviderStatus | null;
  readonly state: ProviderSetupState;
}

export interface ProviderSetup {
  readonly rows: readonly ProviderSetupRow[];
  readonly summary: ProviderSetupSummary;
  readonly setProviderDisabled: (provider: ProviderKind, disabled: boolean) => void;
}

/** A disabled provider reports unavailable, so its last enabled status stands in and the agents step keeps showing "installed". */
function useDetectedProviderStatuses(): readonly ServerProviderStatus[] {
  const { settings } = useAppSettings();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const providers = serverConfigQuery.data?.providers ?? EMPTY_STATUSES;
  // Onboarding switches control the default instances; filter before caching so a custom instance cannot replace the default's status.
  const defaultProviders = useMemo(
    () =>
      providers.flatMap((status) => {
        const provider = status.driver ?? status.provider;
        return isProviderKind(provider) && providerStatusInstanceKey(status) === provider
          ? [{ provider, status }]
          : [];
      }),
    [providers],
  );
  const [lastEnabled, setLastEnabled] = useState<ReadonlyMap<ProviderKind, ServerProviderStatus>>(
    () => new Map(),
  );
  // Remembered during render so a disabled provider never paints without its last enabled status.
  const enabledProviders = defaultProviders.filter(({ status }) => status.enabled !== false);
  if (!enabledProviders.every(({ provider, status }) => lastEnabled.get(provider) === status)) {
    const next = new Map(lastEnabled);
    for (const { provider, status } of enabledProviders) next.set(provider, status);
    setLastEnabled(next);
  }
  return useMemo(
    () =>
      defaultProviders.flatMap(({ provider, status: reported }) => {
        const status =
          reported.enabled === false ? (lastEnabled.get(provider) ?? reported) : reported;
        const normalized = normalizeProviderStatusForLocalConfig({
          provider,
          status,
          customBinaryPath: getCustomBinaryPathForProvider(settings, provider),
        });
        return normalized ? [normalized] : [];
      }),
    [defaultProviders, lastEnabled, settings],
  );
}

/** disabledProviders is server-owned and applied only after the round trip; writes come from this draft so toggles do not overwrite each other. */
function useDisabledProvidersDraft(): {
  readonly disabled: ReadonlySet<ProviderKind>;
  readonly setProviderDisabled: (provider: ProviderKind, disabled: boolean) => void;
} {
  const { settings, updateSettingsAndWait } = useAppSettings();
  const [draft, setDraft] = useState<ReadonlySet<ProviderKind>>(
    () => new Set(settings.disabledProviders),
  );
  const draftRef = useRef(draft);
  // State, not a ref: a rejected write refetches settings before the count drops, so the resync must rerun once the last write settles.
  const [pendingWrites, setPendingWrites] = useState(0);
  const serverDisabledProviders = settings.disabledProviders;

  useEffect(() => {
    if (pendingWrites > 0) return;
    const next = new Set(serverDisabledProviders);
    draftRef.current = next;
    setDraft(next);
  }, [pendingWrites, serverDisabledProviders]);

  const setProviderDisabled = (provider: ProviderKind, disabled: boolean) => {
    const next = new Set(draftRef.current);
    if (disabled) {
      next.add(provider);
    } else {
      next.delete(provider);
    }
    draftRef.current = next;
    setDraft(next);
    setPendingWrites((count) => count + 1);
    void updateSettingsAndWait({ disabledProviders: [...next] }).finally(() => {
      setPendingWrites((count) => count - 1);
    });
  };

  return { disabled: draft, setProviderDisabled };
}

export function useProviderSetup(detection: ProviderDetection): ProviderSetup {
  const statuses = useDetectedProviderStatuses();
  const { disabled, setProviderDisabled } = useDisabledProvidersDraft();
  const rows = VISIBLE_PROVIDER_DESCRIPTORS.map((descriptor) => {
    const status = findProviderStatus(statuses, descriptor.kind);
    const state = classifyProviderSetup({
      status,
      disabled: disabled.has(descriptor.kind),
      detecting: detection.detecting,
      detectionFailed: detection.failed,
    });
    return { descriptor, status, state };
  });
  const summary = summarizeProviderSetup(
    rows.map((row) => ({ provider: row.descriptor.kind, state: row.state })),
  );
  return { rows, summary, setProviderDisabled };
}
