import { describe, expect, it } from "vitest";

import {
  classifyProviderSetup,
  describeOnboardingAgentSummary,
  isOnboardingSetupStep,
  nextOnboardingStep,
  previousOnboardingStep,
  resolveLocalOnboardingCompletion,
  resolveOnboardingImportOffer,
  resolveOnboardingSteps,
  resolveOnboardingCompletionToReconcile,
  resolveOnboardingGate,
  summarizeProviderSetup,
  toggleSelection,
  type OnboardingImportScan,
} from "./logic";

const COMPLETED_AT = "2026-09-07T00:00:00.000Z";
const NOW = "2026-09-08T00:00:00.000Z";

const GATE_BASE = {
  installationKeyStatus: "success",
  threadsHydrated: true,
  settingsSettled: true,
  projectCount: 0,
  serverCompletedAt: null,
  localCompletedAt: null,
} as const;

const RECONCILE_BASE = {
  threadsHydrated: true,
  settingsAvailable: true,
  projectCount: 0,
  serverCompletedAt: null,
  localCompletedAt: null,
  now: NOW,
} as const;

describe("onboarding steps", () => {
  const FULL = resolveOnboardingSteps({
    remoteAvailable: true,
    offerAccount: true,
    signedIn: true,
    offerImport: false,
  });

  it("shows only the local steps when this build cannot pair a phone", () => {
    expect(
      resolveOnboardingSteps({
        remoteAvailable: false,
        offerAccount: true,
        signedIn: true,
        offerImport: false,
      }),
    ).toEqual(["welcome", "agents", "tasks", "ready"]);
  });

  it("offers the account step only to a signed-out user and pairing only once signed in", () => {
    expect(
      resolveOnboardingSteps({
        remoteAvailable: true,
        offerAccount: true,
        signedIn: false,
        offerImport: false,
      }),
    ).toEqual(["welcome", "agents", "tasks", "pocket", "account", "ready"]);
    expect(
      resolveOnboardingSteps({
        remoteAvailable: true,
        offerAccount: false,
        signedIn: true,
        offerImport: false,
      }),
    ).toEqual(["welcome", "agents", "tasks", "pocket", "pair", "ready"]);
    expect(FULL).toEqual(["welcome", "agents", "tasks", "pocket", "account", "pair", "ready"]);
  });

  it("clamps navigation at both ends", () => {
    expect(nextOnboardingStep(FULL, "welcome")).toBe("agents");
    expect(nextOnboardingStep(FULL, "ready")).toBe("ready");
    expect(previousOnboardingStep(FULL, "agents")).toBe("welcome");
    expect(previousOnboardingStep(FULL, "welcome")).toBe("welcome");
  });

  it("skips steps this run does not show, even from a step that just left the list", () => {
    const signedOut = resolveOnboardingSteps({
      remoteAvailable: true,
      offerAccount: true,
      signedIn: false,
      offerImport: false,
    });
    expect(nextOnboardingStep(signedOut, "account")).toBe("ready");
    expect(previousOnboardingStep(signedOut, "ready")).toBe("account");
    // Signing out on the pairing step drops it from the list; navigation still resolves.
    expect(nextOnboardingStep(signedOut, "pair")).toBe("ready");
    expect(previousOnboardingStep(signedOut, "pair")).toBe("account");
  });

  it("places the import step after the agents while a Codex or Claude Code scan can still find work", () => {
    const offered = (scan: OnboardingImportScan) =>
      resolveOnboardingImportOffer({ importProviderConnected: true, scan });
    const stillLooking: OnboardingImportScan[] = ["idle", "scanning", "found"];
    expect(stillLooking.map(offered)).toEqual([true, true, true]);
    expect(offered("empty")).toBe(false);
    expect(offered("failed")).toBe(false);
    expect(resolveOnboardingImportOffer({ importProviderConnected: false, scan: "found" })).toBe(
      false,
    );
    const withImport = resolveOnboardingSteps({
      remoteAvailable: false,
      offerAccount: true,
      signedIn: true,
      offerImport: true,
    });
    expect(withImport).toEqual(["welcome", "agents", "import", "tasks", "ready"]);
    // A scan that ends empty while the step is open moves on to the next step.
    expect(
      nextOnboardingStep(
        resolveOnboardingSteps({
          remoteAvailable: false,
          offerAccount: true,
          signedIn: true,
          offerImport: false,
        }),
        "import",
      ),
    ).toBe("tasks");
  });

  it("treats everything after the welcome as a setup step", () => {
    expect(isOnboardingSetupStep("welcome")).toBe(false);
    expect(isOnboardingSetupStep("agents")).toBe(true);
    expect(isOnboardingSetupStep("ready")).toBe(true);
  });
});

describe("resolveOnboardingGate", () => {
  it("stays pending until projects and settings have loaded", () => {
    expect(resolveOnboardingGate({ ...GATE_BASE, threadsHydrated: false })).toBe("pending");
    expect(resolveOnboardingGate({ ...GATE_BASE, settingsSettled: false })).toBe("pending");
  });

  it("waits for the installation identity before offering first-run completion", () => {
    expect(resolveOnboardingGate({ ...GATE_BASE, installationKeyStatus: "pending" })).toBe(
      "pending",
    );
  });

  it("leaves the app usable after config failure and offers the tour after recovery", () => {
    expect(resolveOnboardingGate({ ...GATE_BASE, installationKeyStatus: "error" })).toBe("hidden");
    expect(resolveOnboardingGate(GATE_BASE)).toBe("show");
  });

  it("hides once any ordinary project exists", () => {
    expect(resolveOnboardingGate({ ...GATE_BASE, projectCount: 1 })).toBe("hidden");
  });

  it("hides when either completion marker is set", () => {
    expect(resolveOnboardingGate({ ...GATE_BASE, serverCompletedAt: COMPLETED_AT })).toBe("hidden");
    // A local marker covers a completion whose server write failed.
    expect(resolveOnboardingGate({ ...GATE_BASE, localCompletedAt: COMPLETED_AT })).toBe("hidden");
  });
});

describe("resolveLocalOnboardingCompletion", () => {
  it("only counts a marker recorded against the current installation", () => {
    const local = { completedAt: COMPLETED_AT, installationKey: "/home/a/.synara/worktrees" };
    expect(resolveLocalOnboardingCompletion(local, "/home/a/.synara/worktrees")).toBe(COMPLETED_AT);
    expect(resolveLocalOnboardingCompletion(local, "/home/b/.synara/worktrees")).toBeNull();
  });

  it("ignores a marker when either installation identity is unknown", () => {
    expect(
      resolveLocalOnboardingCompletion({ completedAt: COMPLETED_AT, installationKey: "/a" }, null),
    ).toBeNull();
    expect(
      resolveLocalOnboardingCompletion({ completedAt: COMPLETED_AT, installationKey: null }, "/a"),
    ).toBeNull();
  });
});

describe("resolveOnboardingCompletionToReconcile", () => {
  it("does not copy an unscoped completion onto a fresh installation", () => {
    const localCompletedAt = resolveLocalOnboardingCompletion(
      { completedAt: COMPLETED_AT, installationKey: null },
      "/new-installation/worktrees",
    );
    expect(
      resolveOnboardingCompletionToReconcile({ ...RECONCILE_BASE, localCompletedAt }),
    ).toBeNull();
    expect(resolveOnboardingGate({ ...GATE_BASE, localCompletedAt })).toBe("show");
  });

  it("does nothing before hydration, without readable settings, or once the server has a marker", () => {
    expect(
      resolveOnboardingCompletionToReconcile({
        ...RECONCILE_BASE,
        threadsHydrated: false,
        localCompletedAt: COMPLETED_AT,
      }),
    ).toBeNull();
    expect(
      resolveOnboardingCompletionToReconcile({
        ...RECONCILE_BASE,
        settingsAvailable: false,
        localCompletedAt: COMPLETED_AT,
      }),
    ).toBeNull();
    expect(
      resolveOnboardingCompletionToReconcile({
        ...RECONCILE_BASE,
        serverCompletedAt: COMPLETED_AT,
        localCompletedAt: COMPLETED_AT,
        projectCount: 3,
      }),
    ).toBeNull();
  });

  it("replays a local completion whose server write failed", () => {
    expect(
      resolveOnboardingCompletionToReconcile({ ...RECONCILE_BASE, localCompletedAt: COMPLETED_AT }),
    ).toBe(COMPLETED_AT);
  });

  it("exempts an installation that predates the tour", () => {
    expect(resolveOnboardingCompletionToReconcile({ ...RECONCILE_BASE, projectCount: 1 })).toBe(
      NOW,
    );
  });
});

describe("classifyProviderSetup", () => {
  it("treats a disabled provider as disabled regardless of detection", () => {
    expect(
      classifyProviderSetup({
        status: { available: true, authStatus: "authenticated" },
        disabled: true,
      }),
    ).toBe("disabled");
  });

  it("calls a provider not installed only when its CLI was not found", () => {
    expect(classifyProviderSetup({ status: null, disabled: false })).toBe("not-installed");
    expect(
      classifyProviderSetup({
        status: { available: false, installed: false, authStatus: "unknown" },
        disabled: false,
      }),
    ).toBe("not-installed");
  });

  it("tells an installed but unusable CLI apart from a missing one", () => {
    // A broken provider home, a failed health check, a timed-out probe: the CLI is there.
    expect(
      classifyProviderSetup({
        status: { available: false, authStatus: "unknown" },
        disabled: false,
      }),
    ).toBe("unavailable");
  });

  it("waits for an in-flight probe before calling a provider without status not installed", () => {
    expect(classifyProviderSetup({ status: null, disabled: false, detecting: true })).toBe(
      "detecting",
    );
    expect(
      classifyProviderSetup({
        status: { available: false, installed: false, authStatus: "unknown" },
        disabled: false,
        detecting: true,
      }),
    ).toBe("not-installed");
    expect(classifyProviderSetup({ status: null, disabled: true, detecting: true })).toBe(
      "disabled",
    );
  });

  it("keeps a missing provider unknown if detection fails", () => {
    expect(classifyProviderSetup({ status: null, disabled: false, detectionFailed: true })).toBe(
      "check-failed",
    );
    expect(
      classifyProviderSetup({
        status: { available: false, installed: false, authStatus: "unknown" },
        disabled: false,
        detectionFailed: true,
      }),
    ).toBe("not-installed");
  });

  it("only asks for sign-in when auth is known to be missing", () => {
    expect(
      classifyProviderSetup({
        status: { available: true, authStatus: "unauthenticated" },
        disabled: false,
      }),
    ).toBe("needs-sign-in");
    expect(
      classifyProviderSetup({
        status: { available: true, authStatus: "unknown" },
        disabled: false,
      }),
    ).toBe("connected");
    expect(
      classifyProviderSetup({
        status: { available: true, authStatus: "authenticated" },
        disabled: false,
      }),
    ).toBe("connected");
  });
});

describe("summarizeProviderSetup", () => {
  it("counts each state and excludes disabled providers from enabled", () => {
    expect(
      summarizeProviderSetup([
        { provider: "codex", state: "connected" },
        { provider: "claudeAgent", state: "needs-sign-in" },
        { provider: "cursor", state: "not-installed" },
        { provider: "opencode", state: "detecting" },
        { provider: "grok", state: "check-failed" },
        { provider: "pi", state: "disabled" },
      ]),
    ).toEqual({
      enabled: 5,
      connected: 1,
      needsSignIn: 1,
      notInstalled: 1,
      unavailable: 0,
      detecting: 1,
      checkFailed: 1,
    });
  });

  it("keeps the final welcome summary truthful until detection succeeds", () => {
    const summaryFor = (state: "detecting" | "check-failed" | "connected") =>
      describeOnboardingAgentSummary(summarizeProviderSetup([{ provider: "codex", state }]));

    expect(summaryFor("detecting")).toBe("Checking agents…");
    expect(summaryFor("check-failed")).toBe("Could not check all agents");
    expect(summaryFor("connected")).toBe("1 agent connected");
  });
});

describe("toggleSelection", () => {
  it("adds and removes without mutating the input", () => {
    const initial: ReadonlySet<string> = new Set(["a"]);
    const added = toggleSelection(initial, "b");
    expect([...added]).toEqual(["a", "b"]);
    expect([...initial]).toEqual(["a"]);
    expect([...toggleSelection(added, "a")]).toEqual(["b"]);
  });
});
