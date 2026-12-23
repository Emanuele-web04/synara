import type { ProviderKind, ServerProviderStatus } from "@synara/contracts";

export const ONBOARDING_STEPS = [
  "welcome",
  "agents",
  "import",
  "tasks",
  "pocket",
  "account",
  "pair",
  "ready",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingStepInputs {
  readonly remoteAvailable: boolean;
  readonly offerAccount: boolean;
  readonly signedIn: boolean;
  readonly offerImport: boolean;
}

export function resolveOnboardingSteps(input: OnboardingStepInputs): readonly OnboardingStep[] {
  return ONBOARDING_STEPS.filter((step) => {
    switch (step) {
      case "pocket":
        return input.remoteAvailable;
      case "account":
        return input.remoteAvailable && input.offerAccount;
      case "pair":
        return input.remoteAvailable && input.signedIn;
      case "import":
        return input.offerImport;
      default:
        return true;
    }
  });
}

export type OnboardingImportScan = "idle" | "scanning" | "found" | "empty" | "failed";

export function resolveOnboardingImportOffer(input: {
  readonly importProviderConnected: boolean;
  readonly scan: OnboardingImportScan;
}): boolean {
  return input.importProviderConnected && input.scan !== "empty" && input.scan !== "failed";
}

function stepRank(step: OnboardingStep): number {
  return ONBOARDING_STEPS.indexOf(step);
}

export function nextOnboardingStep(
  steps: readonly OnboardingStep[],
  step: OnboardingStep,
): OnboardingStep {
  return steps.find((candidate) => stepRank(candidate) > stepRank(step)) ?? "ready";
}

export function previousOnboardingStep(
  steps: readonly OnboardingStep[],
  step: OnboardingStep,
): OnboardingStep {
  return steps.findLast((candidate) => stepRank(candidate) < stepRank(step)) ?? "welcome";
}

export function isOnboardingSetupStep(step: OnboardingStep): boolean {
  return step !== "welcome";
}

export interface LocalOnboardingCompletion {
  readonly completedAt: string | null;
  /** A browser origin can later point at a different server home; a marker from another installation must not hide its tour. */
  readonly installationKey: string | null;
}

export function resolveLocalOnboardingCompletion(
  local: LocalOnboardingCompletion,
  currentInstallationKey: string | null,
): string | null {
  if (local.completedAt === null) return null;
  if (currentInstallationKey === null || local.installationKey === null) {
    return null;
  }
  return local.installationKey === currentInstallationKey ? local.completedAt : null;
}

export type OnboardingGate = "pending" | "show" | "hidden";

export interface OnboardingGateInputs {
  readonly installationKeyStatus: "pending" | "success" | "error";
  readonly threadsHydrated: boolean;
  readonly settingsSettled: boolean;
  readonly projectCount: number;
  readonly serverCompletedAt: string | null;
  readonly localCompletedAt: string | null;
}

export function resolveOnboardingGate(input: OnboardingGateInputs): OnboardingGate {
  if (
    input.installationKeyStatus === "pending" ||
    !input.threadsHydrated ||
    !input.settingsSettled
  ) {
    return "pending";
  }
  if (input.installationKeyStatus === "error") return "hidden";
  const completed = input.serverCompletedAt !== null || input.localCompletedAt !== null;
  return !completed && input.projectCount === 0 ? "show" : "hidden";
}

export interface OnboardingReconcileInputs {
  readonly threadsHydrated: boolean;
  readonly settingsAvailable: boolean;
  readonly projectCount: number;
  readonly serverCompletedAt: string | null;
  readonly localCompletedAt: string | null;
  readonly now: string;
}

export function resolveOnboardingCompletionToReconcile(
  input: OnboardingReconcileInputs,
): string | null {
  if (!input.threadsHydrated || !input.settingsAvailable || input.serverCompletedAt !== null) {
    return null;
  }
  if (input.localCompletedAt !== null) {
    return input.localCompletedAt;
  }
  return input.projectCount > 0 ? input.now : null;
}

export type ProviderSetupState =
  | "connected"
  | "needs-sign-in"
  | "not-installed"
  | "unavailable"
  | "detecting"
  | "check-failed"
  | "disabled";

export function classifyProviderSetup(input: {
  readonly status:
    | Pick<ServerProviderStatus, "available" | "authStatus" | "installed">
    | null
    | undefined;
  readonly disabled: boolean;
  readonly detecting?: boolean;
  readonly detectionFailed?: boolean;
}): ProviderSetupState {
  if (input.disabled) return "disabled";
  if (!input.status && input.detecting) return "detecting";
  if (!input.status && input.detectionFailed) return "check-failed";
  if (!input.status) return "not-installed";
  if (!input.status.available) {
    // Only a CLI the server could not find is "not installed"; any other unavailable one is installed but broken.
    return input.status.installed === false ? "not-installed" : "unavailable";
  }
  return input.status.authStatus === "unauthenticated" ? "needs-sign-in" : "connected";
}

export interface ProviderSetupSummary {
  readonly enabled: number;
  readonly connected: number;
  readonly needsSignIn: number;
  readonly notInstalled: number;
  readonly unavailable: number;
  readonly detecting: number;
  readonly checkFailed: number;
}

export function summarizeProviderSetup(
  states: ReadonlyArray<{ readonly provider: ProviderKind; readonly state: ProviderSetupState }>,
): ProviderSetupSummary {
  let enabled = 0;
  let connected = 0;
  let needsSignIn = 0;
  let notInstalled = 0;
  let unavailable = 0;
  let detecting = 0;
  let checkFailed = 0;
  for (const entry of states) {
    if (entry.state !== "disabled") enabled += 1;
    if (entry.state === "connected") connected += 1;
    if (entry.state === "needs-sign-in") needsSignIn += 1;
    if (entry.state === "not-installed") notInstalled += 1;
    if (entry.state === "unavailable") unavailable += 1;
    if (entry.state === "detecting") detecting += 1;
    if (entry.state === "check-failed") checkFailed += 1;
  }
  return { enabled, connected, needsSignIn, notInstalled, unavailable, detecting, checkFailed };
}

export function describeOnboardingAgentSummary(summary: ProviderSetupSummary): string {
  if (summary.detecting > 0) return "Checking agents…";
  if (summary.checkFailed > 0) return "Could not check all agents";
  return `${summary.connected} agent${summary.connected === 1 ? "" : "s"} connected`;
}

export function toggleSelection<T>(selection: ReadonlySet<T>, id: T): ReadonlySet<T> {
  const next = new Set(selection);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}
