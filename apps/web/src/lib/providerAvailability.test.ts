import { describe, expect, it, vi } from "vitest";

import type { ProviderKind, ServerProviderStatus } from "@synara/contracts";
import {
  findProviderStatus,
  isProviderUsable,
  normalizeProviderStatusForLocalConfig,
  providerUnavailableReason,
  resolveAvailableProviderPreference,
  resolveProviderSendAvailability,
  resolveProviderSendAvailabilityWithRefresh,
  resolveUnsentComposerProvider,
  resolveVoiceTranscriptionTarget,
} from "./providerAvailability";

const BASE_STATUS: ServerProviderStatus = {
  provider: "antigravity",
  instanceId: "antigravity",
  driver: "antigravity",
  status: "error",
  available: false,
  authStatus: "unknown",
  checkedAt: "2026-04-17T10:00:00.000Z",
  message: "Antigravity CLI (`agy`) is not installed or not on PATH.",
};

const READY_STATUS: ServerProviderStatus = {
  ...BASE_STATUS,
  available: true,
  status: "ready",
  authStatus: "authenticated",
};

const isProviderEnabled = (provider: ProviderKind) => provider !== "mistralVibe";

describe("normalizeProviderStatusForLocalConfig", () => {
  it("keeps Antigravity interactive when a custom binary path is configured locally", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "antigravity",
        status: BASE_STATUS,
        customBinaryPath: "/opt/homebrew/bin/agy",
      }),
    ).toEqual({
      ...BASE_STATUS,
      available: true,
      status: "warning",
      message:
        "Antigravity uses a custom local binary path in this app. Availability will be confirmed when you start a session.",
    });
  });

  it("makes a disabled provider unavailable before its health status refreshes", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "opencode",
        status: {
          ...READY_STATUS,
          provider: "opencode",
          instanceId: "opencode",
          driver: "opencode",
          message: "OpenCode is ready.",
        },
        customBinaryPath: "/custom/bin/opencode",
        disabled: true,
      }),
    ).toEqual({
      provider: "opencode",
      instanceId: "opencode",
      driver: "opencode",
      enabled: false,
      status: "warning",
      available: false,
      authStatus: "unknown",
      checkedAt: BASE_STATUS.checkedAt,
      message: "Provider is disabled in Synara settings.",
    });
  });

  it("marks a custom-path provider ready after a successful session confirms it", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "opencode",
        status: {
          ...BASE_STATUS,
          provider: "opencode",
          instanceId: "opencode",
          driver: "opencode",
          message: "OpenCode CLI (`opencode`) is not installed or not on PATH.",
        },
        customBinaryPath: "/custom/bin/opencode",
        confirmedCustomBinaryPath: "/custom/bin/opencode",
      }),
    ).toEqual({
      provider: "opencode",
      instanceId: "opencode",
      driver: "opencode",
      authStatus: "unknown",
      available: true,
      checkedAt: BASE_STATUS.checkedAt,
      status: "ready",
    });
  });

  it("preserves provider instance metadata when a confirmed custom path becomes ready", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "claudeAgent",
        status: {
          ...BASE_STATUS,
          provider: "claudeAgent",
          driver: "claudeAgent",
          instanceId: "claude_work",
          displayName: "Claude Work",
          message: "Claude Code CLI (`claude`) is not installed or not on PATH.",
        },
        customBinaryPath: "/custom/bin/claude",
        confirmedCustomBinaryPath: "/custom/bin/claude",
      }),
    ).toEqual({
      provider: "claudeAgent",
      driver: "claudeAgent",
      instanceId: "claude_work",
      displayName: "Claude Work",
      authStatus: "unknown",
      available: true,
      checkedAt: BASE_STATUS.checkedAt,
      status: "ready",
    });
  });

  it("keeps warning when a different custom path was confirmed", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "opencode",
        status: {
          ...BASE_STATUS,
          provider: "opencode",
          instanceId: "opencode",
          driver: "opencode",
          message: "OpenCode CLI (`opencode`) is not installed or not on PATH.",
        },
        customBinaryPath: "/custom/bin/opencode-next",
        confirmedCustomBinaryPath: "/custom/bin/opencode",
      }),
    ).toEqual({
      ...BASE_STATUS,
      provider: "opencode",
      instanceId: "opencode",
      driver: "opencode",
      available: true,
      status: "warning",
      message:
        "OpenCode uses a custom local binary path in this app. Availability will be confirmed when you start a session.",
    });
  });

  it("does not use custom binary fallback for disabled provider instances", () => {
    const disabledStatus: ServerProviderStatus = {
      ...BASE_STATUS,
      instanceId: "antigravity_work",
      displayName: "Antigravity Work",
      enabled: false,
      message: "Provider is disabled in Synara settings.",
    };

    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "antigravity",
        status: disabledStatus,
        customBinaryPath: "/opt/homebrew/bin/gemini",
      }),
    ).toEqual(disabledStatus);
  });

  it("preserves authenticated and unauthenticated statuses", () => {
    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "antigravity",
        status: { ...BASE_STATUS, available: true, status: "ready", authStatus: "authenticated" },
        customBinaryPath: "/opt/homebrew/bin/agy",
      }),
    ).toEqual({ ...BASE_STATUS, available: true, status: "ready", authStatus: "authenticated" });

    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "antigravity",
        status: { ...BASE_STATUS, authStatus: "unauthenticated" },
        customBinaryPath: "/opt/homebrew/bin/agy",
      }),
    ).toEqual({ ...BASE_STATUS, authStatus: "unauthenticated" });
  });

  it("does not reuse Auto capability from a different Claude binary", () => {
    const status: ServerProviderStatus = {
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      status: "ready",
      available: true,
      authStatus: "authenticated",
      supportsAutoRuntimeMode: true,
      autoRuntimeModeBinaryPath: "claude",
      checkedAt: BASE_STATUS.checkedAt,
    };

    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "claudeAgent",
        status,
        customBinaryPath: "/custom/bin/claude",
      }),
    ).toEqual({
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      status: "ready",
      available: true,
      authStatus: "authenticated",
      checkedAt: BASE_STATUS.checkedAt,
    });
  });

  it("preserves Auto capability probed from the selected Codex binary", () => {
    const status: ServerProviderStatus = {
      provider: "codex",
      instanceId: "codex",
      driver: "codex",
      status: "ready",
      available: true,
      authStatus: "authenticated",
      supportsAutoRuntimeMode: true,
      autoRuntimeModeBinaryPath: "/custom/bin/codex",
      checkedAt: BASE_STATUS.checkedAt,
    };

    expect(
      normalizeProviderStatusForLocalConfig({
        provider: "codex",
        status,
        customBinaryPath: "/custom/bin/codex",
      }),
    ).toEqual(status);
  });
});

describe("resolveVoiceTranscriptionTarget", () => {
  const codexStatus = (
    instanceId: string,
    voiceTranscriptionAvailable: boolean | undefined,
  ): ServerProviderStatus => ({
    ...READY_STATUS,
    provider: "codex",
    driver: "codex",
    instanceId,
    displayName: instanceId,
    ...(voiceTranscriptionAvailable === undefined ? {} : { voiceTranscriptionAvailable }),
  });
  const providerInstances = [
    {
      instanceId: "codex" as const,
      provider: "codex" as const,
      enabled: true,
      isDefault: true,
    },
    {
      instanceId: "codex_work" as const,
      provider: "codex" as const,
      enabled: true,
      isDefault: false,
    },
  ];

  it("uses a capable selected Codex account", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [codexStatus("codex", true), codexStatus("codex_work", true)],
        providerInstances,
        selectedProvider: "codex",
        selectedProviderInstanceId: "codex_work",
      })?.instanceId,
    ).toBe("codex_work");
  });

  it("uses a secondary capable Codex account when the default cannot transcribe", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [codexStatus("codex", false), codexStatus("codex_work", true)],
        providerInstances,
        selectedProvider: "grok",
        selectedProviderInstanceId: "grok",
      })?.instanceId,
    ).toBe("codex_work");
  });

  it("chooses secondary accounts deterministically regardless of status arrival order", () => {
    const instances = [
      ...providerInstances,
      {
        instanceId: "codex_alpha" as const,
        provider: "codex" as const,
        enabled: true,
        isDefault: false,
      },
    ];
    const statuses = [
      codexStatus("codex_work", true),
      codexStatus("codex_alpha", true),
      codexStatus("codex", false),
    ];

    expect(
      resolveVoiceTranscriptionTarget({
        statuses,
        providerInstances: instances,
        selectedProvider: "grok",
        selectedProviderInstanceId: "grok",
      })?.instanceId,
    ).toBe("codex_alpha");
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: statuses.toReversed(),
        providerInstances: instances.toReversed(),
        selectedProvider: "grok",
        selectedProviderInstanceId: "grok",
      })?.instanceId,
    ).toBe("codex_alpha");
  });

  it("ignores a removed selected account even when its stale status advertises voice", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [codexStatus("codex", true), codexStatus("codex_removed", true)],
        providerInstances,
        selectedProvider: "codex",
        selectedProviderInstanceId: "codex_removed",
      })?.instanceId,
    ).toBe("codex");
  });

  it("returns no target when all configured Codex instances are disabled", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [codexStatus("codex", true), codexStatus("codex_work", true)],
        providerInstances: providerInstances.map((instance) => ({ ...instance, enabled: false })),
        selectedProvider: "codex",
        selectedProviderInstanceId: "codex_work",
      }),
    ).toBeNull();
  });

  it("does not resurrect a status-only stale Codex instance", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [codexStatus("codex_removed", true)],
        providerInstances: [],
        selectedProvider: "grok",
        selectedProviderInstanceId: "grok",
      }),
    ).toBeNull();
  });

  it("does not fall back to an unavailable configured instance", () => {
    expect(
      resolveVoiceTranscriptionTarget({
        statuses: [{ ...codexStatus("codex", true), available: false }],
        providerInstances: providerInstances.slice(0, 1),
        selectedProvider: "grok",
        selectedProviderInstanceId: "grok",
      }),
    ).toBeNull();
  });
});

describe("isProviderUsable", () => {
  it("blocks unavailable or unauthenticated providers", () => {
    expect(isProviderUsable(null)).toBe(false);
    expect(isProviderUsable(undefined)).toBe(false);
    expect(isProviderUsable(BASE_STATUS)).toBe(false);
    expect(
      isProviderUsable({ ...BASE_STATUS, available: true, authStatus: "unauthenticated" }),
    ).toBe(false);
    expect(
      isProviderUsable({
        ...BASE_STATUS,
        available: true,
        status: "warning",
        authStatus: "authenticated",
      }),
    ).toBe(true);
    expect(
      isProviderUsable({
        ...BASE_STATUS,
        available: true,
        status: "ready",
        authStatus: "authenticated",
      }),
    ).toBe(true);
  });

  it("allows the local custom-binary confirmation fallback to start a session", () => {
    const normalized = normalizeProviderStatusForLocalConfig({
      provider: "grok",
      status: {
        ...BASE_STATUS,
        provider: "grok",
        instanceId: "grok",
        driver: "grok",
      },
      customBinaryPath: "/opt/homebrew/bin/grok",
    });

    expect(normalized?.status).toBe("warning");
    expect(isProviderUsable(normalized)).toBe(true);
    expect(
      resolveProviderSendAvailability({ provider: "grok", statuses: [normalized!] }),
    ).toMatchObject({
      usable: true,
    });
  });
});

describe("resolveAvailableProviderPreference", () => {
  it("keeps an installed preferred provider", () => {
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "antigravity",
        statuses: [READY_STATUS],
      }),
    ).toBe("antigravity");
  });

  it("keeps the preferred Claude provider when its default account is disabled and a sibling is usable", () => {
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "claudeAgent",
        statuses: [
          { ...READY_STATUS, provider: "codex", driver: "codex", instanceId: "codex" },
          {
            ...READY_STATUS,
            provider: "claudeAgent",
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            enabled: false,
            available: false,
          },
          {
            ...READY_STATUS,
            provider: "claudeAgent",
            driver: "claudeAgent",
            instanceId: "work_claude",
          },
        ],
        providerOrder: ["codex", "claudeAgent"],
      }),
    ).toBe("claudeAgent");
  });

  it("falls back to the first visible authenticated provider in picker order", () => {
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "antigravity",
        statuses: [
          BASE_STATUS,
          {
            ...READY_STATUS,
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            authStatus: "unauthenticated",
          },
          {
            ...READY_STATUS,
            provider: "cursor",
            instanceId: "cursor",
            driver: "cursor",
          },
        ],
        providerOrder: ["claudeAgent", "cursor"],
      }),
    ).toBe("cursor");
  });

  it("falls back when the preferred provider is installed but unauthenticated", () => {
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "claudeAgent",
        statuses: [
          {
            ...READY_STATUS,
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            authStatus: "unauthenticated",
          },
          {
            ...READY_STATUS,
            provider: "codex",
            instanceId: "codex",
            driver: "codex",
          },
        ],
      }),
    ).toBe("codex");
  });

  it("preserves the preference while provider status is loading", () => {
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "antigravity",
        statuses: [],
      }),
    ).toBe("antigravity");
  });

  it("ignores a beta-gated provider and its statuses", () => {
    const statuses = [
      {
        ...READY_STATUS,
        provider: "mistralVibe",
        instanceId: "mistralVibe",
        driver: "mistralVibe",
      },
      { ...READY_STATUS, provider: "codex", instanceId: "codex", driver: "codex" },
    ] as const;
    expect(
      resolveAvailableProviderPreference({
        preferredProvider: "mistralVibe",
        statuses,
        providerOrder: ["mistralVibe", "codex"],
        isProviderEnabled,
      }),
    ).toBe("codex");
    expect(
      resolveUnsentComposerProvider({
        explicitProvider: "mistralVibe",
        threadProvider: "mistralVibe",
        defaultProvider: "mistralVibe",
        statuses,
        isProviderEnabled,
      }),
    ).toBe("codex");
  });
});

describe("resolveProviderSendAvailabilityWithRefresh", () => {
  it("returns usable providers without refreshing", async () => {
    const refreshStatuses = vi.fn(async () => null);

    await expect(
      resolveProviderSendAvailabilityWithRefresh({
        provider: "antigravity",
        statuses: [READY_STATUS],
        refreshStatuses,
      }),
    ).resolves.toMatchObject({ usable: true });
    expect(refreshStatuses).not.toHaveBeenCalled();
  });

  it("rechecks missing provider status before showing the loading block", async () => {
    const refreshStatuses = vi.fn(async () => [READY_STATUS]);

    await expect(
      resolveProviderSendAvailabilityWithRefresh({
        provider: "antigravity",
        statuses: [],
        refreshStatuses,
      }),
    ).resolves.toMatchObject({ usable: true });
    expect(refreshStatuses).toHaveBeenCalledTimes(1);
  });

  it("rechecks stale unauthenticated status before blocking send", async () => {
    const refreshStatuses = vi.fn(async () => [READY_STATUS]);

    await expect(
      resolveProviderSendAvailabilityWithRefresh({
        provider: "antigravity",
        statuses: [
          { ...BASE_STATUS, available: true, status: "error", authStatus: "unauthenticated" },
        ],
        refreshStatuses,
      }),
    ).resolves.toMatchObject({ usable: true });
    expect(refreshStatuses).toHaveBeenCalledTimes(1);
  });

  it("keeps the original blocked reason when refresh fails", async () => {
    await expect(
      resolveProviderSendAvailabilityWithRefresh({
        provider: "antigravity",
        statuses: [{ ...BASE_STATUS, authStatus: "unauthenticated" }],
        refreshStatuses: vi.fn(async () => {
          throw new Error("refresh failed");
        }),
      }),
    ).resolves.toMatchObject({
      usable: false,
      unavailableReason: "Antigravity is not authenticated yet.",
    });
  });
});

describe("providerUnavailableReason", () => {
  it("uses provider instance display names when available", () => {
    expect(
      providerUnavailableReason({
        ...BASE_STATUS,
        provider: "claudeAgent",
        instanceId: "claude_work",
        driver: "claudeAgent",
        displayName: "Claude Work",
        authStatus: "unauthenticated",
      }),
    ).toBe("Claude Work is not authenticated yet.");
  });
});

describe("findProviderStatus", () => {
  it("selects the exact provider instance when multiple instances share a provider", () => {
    const statuses: ServerProviderStatus[] = [
      {
        ...BASE_STATUS,
        provider: "claudeAgent",
        instanceId: "claude",
        driver: "claudeAgent",
        displayName: "Claude",
        status: "ready",
        available: true,
        authStatus: "authenticated",
      },
      {
        ...BASE_STATUS,
        provider: "claudeAgent",
        instanceId: "claude_work",
        driver: "claudeAgent",
        displayName: "Work",
        message: "Work account is disabled.",
      },
    ];

    expect(findProviderStatus(statuses, "claudeAgent", "claude_work")).toEqual(statuses[1]);
    expect(
      resolveProviderSendAvailability({
        provider: "claudeAgent",
        instanceId: "claude_work",
        statuses,
      }),
    ).toMatchObject({
      usable: false,
      unavailableReason: "Work account is disabled.",
    });
  });

  it("does not fall back to the default provider status when an explicit instance is missing", () => {
    const statuses: ServerProviderStatus[] = [
      {
        ...BASE_STATUS,
        provider: "claudeAgent",
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        displayName: "Claude",
        status: "ready",
        available: true,
        authStatus: "authenticated",
      },
    ];

    expect(findProviderStatus(statuses, "claudeAgent", "claude_work")).toBeNull();
    expect(
      resolveProviderSendAvailability({
        provider: "claudeAgent",
        instanceId: "claude_work",
        statuses,
      }),
    ).toMatchObject({
      usable: false,
      unavailableReason: "Provider status is still loading.",
    });
  });
});
