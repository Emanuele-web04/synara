// FILE: useOnboardingImportScan.ts
// Purpose: Looks for Codex and Claude Code projects in the background as soon as one of
//          those agents is connected, so the onboarding import step opens with results.
// Layer: Web hook (onboarding)

import {
  PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
  type ListProjectImportsResult,
  type ProjectImportProvider,
} from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { ensureNativeApi } from "~/nativeApi";
import type { OnboardingImportScan } from "./logic";

export interface OnboardingImportScanState {
  readonly scan: OnboardingImportScan;
  readonly result: ListProjectImportsResult | null;
  readonly rescan: () => Promise<void>;
}

/** Found means at least one project still holds something to bring in. */
function hasImportableProjects(result: ListProjectImportsResult): boolean {
  return result.projects.some(
    (project) =>
      project.importedCount < project.threadCount ||
      (project.threadCount === 0 && project.existingProjectId === null),
  );
}

export function useOnboardingImportScan(
  providers: readonly ProjectImportProvider[],
): OnboardingImportScanState {
  const [state, setState] = useState<{
    scan: OnboardingImportScan;
    result: ListProjectImportsResult | null;
  }>({ scan: "idle", result: null });
  const providerKey = [...providers].toSorted().join(",");
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scanProviders = useCallback(async (key: string, quiet: boolean) => {
    const request = ++requestRef.current;
    if (!quiet) setState((current) => ({ ...current, scan: "scanning" }));
    try {
      const result = await ensureNativeApi().orchestration.listProjectImports({
        providers: key.split(",") as ProjectImportProvider[],
        threadLimit: PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
      });
      if (!mountedRef.current || request !== requestRef.current) return;
      setState({ scan: hasImportableProjects(result) ? "found" : "empty", result });
    } catch {
      if (!mountedRef.current || request !== requestRef.current) return;
      setState((current) => (quiet && current.result ? current : { scan: "failed", result: null }));
    }
  }, []);

  useEffect(() => {
    if (!providerKey) return;
    void scanProviders(providerKey, false);
  }, [providerKey, scanProviders]);

  const rescan = useCallback(
    () => (providerKey ? scanProviders(providerKey, true) : Promise.resolve()),
    [providerKey, scanProviders],
  );

  return { scan: providerKey ? state.scan : "idle", result: state.result, rescan };
}
