// FILE: ConnectionsSettingsPanel.browser.tsx
// Purpose: Browser coverage for the Connections pane — tabs, the allow switch,
//          revoking a device, the Add dialog (QR, code, manual approval), and
//          keep-awake.
// Layer: Browser UI test

import "../../index.css";

import type { AccountBillingStatus, AccountStatus, DesktopKeepAwakeState } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, type CSSProperties } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const fixture = vi.hoisted(() => {
  const state = {
    allowConnections: true as boolean | undefined,
    approved: false,
    rejected: false,
    codesCreated: 0,
    codeFailuresRemaining: 0,
    deviceInfoFailuresRemaining: 0,
    deviceRegistration: "ready" as "ready" | "revoked" | "replaced",
    deviceRegistrationFailuresRemaining: 0,
    deviceRecoveryChecks: 0,
    listGate: null as Promise<void> | null,
    revoked: [] as string[],
    connected: false,
    sshProblem: undefined as string | undefined,
    sshHostPaired: false,
    sshSetupSucceeds: false,
    sshCopyGate: null as Promise<void> | null,
    sshUpdateReady: false,
  };
  const hostState = () => ({
    kind: "host-state" as const,
    rootFingerprint: "a".repeat(64),
    rootNeedsRepair: false,
    rootExpiresAt: "2036-09-01T12:00:00Z",
    ...(state.allowConnections === undefined ? {} : { allowConnections: state.allowConnections }),
    devices: [
      {
        deviceJkt: "iphone-jkt",
        label: "iOS 27.0.1 iPhone",
        publicKey: {},
        generation: 1,
        approvedAt: "2026-09-01T10:00:00.000Z",
        revokedAt: null,
        enrolledVia: "qr" as const,
        lastConnectedAt: new Date(Date.now() - 19 * 3_600_000).toISOString(),
      },
      {
        deviceJkt: "ipad-jkt",
        label: "Ada's iPad",
        publicKey: {},
        generation: 1,
        approvedAt: "2026-09-02T10:00:00.000Z",
        revokedAt: null,
        lastConnectedAt: null,
      },
    ].filter((device) => !state.revoked.includes(device.deviceJkt)),
    invitations:
      state.approved || state.rejected
        ? []
        : [
            {
              inviteId: "pending-fixture",
              expiresAt: new Date(Date.now() + 600_000).toISOString(),
              approved: false,
              revoked: false,
              pendingDevice: {
                label: "Emanuele’s MacBook",
                deviceJkt: "Exact-requesting-device-fingerprint-123456789",
                publicKey: {},
              },
            },
          ],
  });
  const status = {
    state: "signed-in",
    accountAuthority: "https://account.example.test/api/v1",
    me: {
      id: "user-1",
      name: "Ada Lovelace",
      email: "ada@example.test",
      organization: { id: "org-1", name: "Personal" },
    },
  } satisfies AccountStatus;
  return {
    state,
    status,
    billingStatus: vi.fn<() => Promise<AccountBillingStatus>>(),
    navigate: vi.fn(),
    confirm: vi.fn(async () => true),
    disconnect: vi.fn(async () => {}),
    recover: vi.fn(),
    toast: vi.fn(),
    connectHost: vi.fn(async (): Promise<never> => {
      throw new Error("The SSH forward closed.");
    }),
    request: vi.fn(async (request: { operation: string; [key: string]: unknown }) => {
      switch (request.operation) {
        case "list-ssh-aliases":
          return {
            kind: "ssh-aliases",
            hosts: [{ alias: "sandbox", user: "dev", hostname: "10.0.4.21" }, { alias: "orb" }],
          };
        case "probe-ssh-host":
          return {
            kind: "ssh-probe",
            system: "Linux",
            arch: "x86_64",
            osName: "Ubuntu 24.04",
            installed: false,
            ...(state.sshProblem ? { problem: state.sshProblem } : {}),
            ...(state.sshProblem === "missing-tools" ? { missing: ["tar", "flock"] } : {}),
          };
        case "ssh-host-versions":
          return {
            kind: "ssh-host-versions",
            desktopVersion: "1.1.0",
            hosts: state.sshHostPaired
              ? [
                  {
                    hostId: "ssh-sandbox",
                    running: "1.0.0",
                    updateReady: state.sshUpdateReady,
                    updating: false,
                  },
                ]
              : [],
          };
        case "restart-ssh-host":
          return { kind: "done" };
        case "copy-ssh-runtime":
          if (state.sshCopyGate) await state.sshCopyGate;
          return { kind: "ssh-runtime-ready" };
        case "ssh-runtime-progress":
          return state.sshCopyGate
            ? {
                kind: "ssh-runtime-progress",
                phase: "copy",
                doneBytes: 40 * 1024 * 1024,
                totalBytes: 80 * 1024 * 1024,
              }
            : { kind: "ssh-runtime-progress", doneBytes: 0 };
        case "add-ssh-host":
          if (state.sshSetupSucceeds)
            return { kind: "paired", environmentId: "env_sandbox", hostId: "ssh-sandbox" };
          throw new Error("The Synara runtime did not become ready on the SSH host.");
        case "device-info":
          if (state.deviceInfoFailuresRemaining > 0) {
            state.deviceInfoFailuresRemaining -= 1;
            throw new Error("The controller was temporarily unavailable.");
          }
          if (state.deviceRegistration === "revoked") {
            state.deviceRecoveryChecks += 1;
            return {
              kind: "device-registration-revoked",
              recoveryId: `00000000-0000-4000-8000-${String(state.deviceRecoveryChecks).padStart(12, "0")}`,
            };
          }
          return {
            kind: "device-info",
            deviceJkt:
              state.deviceRegistration === "replaced" ? "replacement-key" : "controller-key",
            label: "This computer",
          };
        case "re-register-device":
          if (state.deviceRegistrationFailuresRemaining > 0) {
            state.deviceRegistrationFailuresRemaining -= 1;
            throw new Error("The controller was temporarily unavailable.");
          }
          state.deviceRegistration = "replaced";
          return { kind: "device-info", deviceJkt: "replacement-key", label: "This computer" };
        case "redeem-code":
          return {
            kind: "pairing-preview",
            inviteId: "computer-pairing",
            environmentId: "env_remote",
            label: "Remote computer",
            rootFingerprint: "b".repeat(64),
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            ...(state.deviceRegistration === "replaced" ? { deviceJkt: "redeemed-key" } : {}),
          };
        case "create-code":
          if (state.codeFailuresRemaining > 0) {
            state.codeFailuresRemaining -= 1;
            throw new Error("Could not create a pairing code.");
          }
          state.codesCreated += 1;
          return {
            kind: "pairing-code",
            code: state.codesCreated === 1 ? "ABCD-2345" : "EFGH-6789",
            inviteId: state.codesCreated === 1 ? "qr-fixture" : `qr-fixture-${state.codesCreated}`,
            rootFingerprint: "a".repeat(64),
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          };
        case "cancel-invitation":
          if (request.inviteId === "pending-fixture") state.rejected = true;
          return { kind: "done" };
        case "set-allow-connections":
          state.allowConnections = request.enabled as boolean;
          return { kind: "done" };
        case "revoke-device":
          state.revoked.push(request.deviceJkt as string);
          return { kind: "done" };
        case "approve":
          state.approved = true;
          return { kind: "done" };
        case "list":
          await state.listGate;
          return hostState();
        default:
          return { kind: "done" };
      }
    }),
  };
});

vi.mock("~/hooks/useAccount", () => ({
  useAccount: () => ({
    me: fixture.status.me,
    status: fixture.status,
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
}));
vi.mock("~/nativeApi", async (importOriginal) => {
  const api = {
    account: { status: async () => fixture.status, billingStatus: fixture.billingStatus },
    dialogs: { confirm: fixture.confirm },
  };
  return {
    ...(await importOriginal<typeof import("~/nativeApi")>()),
    readNativeApi: () => api,
    ensureNativeApi: () => api,
  };
});
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: fixture.toast } }));
vi.mock("~/lib/hosts/api", async (original) => ({
  ...(await original<typeof import("~/lib/hosts/api")>()),
  readHostsApi: () => ({ remoteAccess: fixture.request, connect: fixture.connectHost }),
}));
vi.mock("~/lib/hosts/executionContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/hosts/executionContext")>()),
  readExecutionContext: () => ({
    controller: {
      channel: "beta",
      environmentId: "controller",
      capabilities: { remoteConnections: true },
    },
    execution: { label: "This computer", environmentId: "controller" },
  }),
}));
vi.mock("~/hooks/useHosts", () => {
  const idle = { isPending: false, mutateAsync: vi.fn(async () => {}) };
  const query = { isPending: false, error: null, refetch: vi.fn(async () => {}) };
  return {
    useHosts: () => ({
      hostsQuery: query,
      enrollmentQuery: query,
      hosts: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          environmentId: "env_studio",
          name: "Studio Mac mini",
          platform: "darwin",
          kind: "local",
          endpoints: [],
          ownerUserId: "user-1",
          discoverable: true,
          linked: true,
          keyGeneration: 1,
          mine: true,
          createdAt: "2026-08-13T10:00:00.000Z",
          lastSeenAt: "2026-08-13T10:00:00.000Z",
        },
      ].flatMap((host) => [
        host,
        { ...host, id: "old-mini", environmentId: "old-mini" },
        { ...host, id: "old-macbook", environmentId: "old-macbook", name: "MacBook" },
        { ...host, id: "this-macbook", environmentId: "controller", name: "This MacBook" },
        ...(fixture.state.sshHostPaired
          ? [
              {
                ...host,
                id: "ssh-sandbox",
                environmentId: "env_sandbox",
                name: "sandbox",
                platform: "linux",
                kind: "ssh-managed",
              },
            ]
          : []),
      ]),
      enrollment: null,
      canManageHost: () => true,
      setDiscoverable: idle,
      unlinkLocalHost: idle,
    }),
    useDevices: () => ({ devicesQuery: query, devices: [], revokeDevice: idle }),
    useHostSessions: () => ({ sessionsQuery: query, sessions: [], endSession: idle }),
    useHostConnections: () => ({
      connectionsQuery: query,
      connections: [
        ...(fixture.state.connected
          ? [{ hostId: "11111111-1111-4111-8111-111111111111", transport: "cloudflare" }]
          : []),
        ...(fixture.state.sshHostPaired ? [{ hostId: "ssh-sandbox", transport: "ssh" }] : []),
      ],
      pairedHosts: [
        {
          hostId: "11111111-1111-4111-8111-111111111111",
          environmentId: "env_studio",
          label: "Studio Mac mini",
          channel: "dev",
        },
        ...(fixture.state.sshHostPaired
          ? [
              {
                hostId: "ssh-sandbox",
                environmentId: "env_sandbox",
                label: "sandbox",
                channel: "dev",
              },
            ]
          : []),
      ],
      connect: idle,
      disconnect: { isPending: false, mutateAsync: fixture.disconnect },
    }),
  };
});

import { ConnectionsSettingsPanel } from "./ConnectionsSettingsPanel";
import {
  addWorkspaceSession,
  readWorkspaceSessions,
  removeWorkspaceSession,
  updateWorkspaceSession,
} from "~/lib/hosts/workspaceSessions";

const keepAwake = {
  state: { enabled: false, active: false, onBattery: false } as DesktopKeepAwakeState,
  getState: vi.fn(async () => keepAwake.state),
  setEnabled: vi.fn(async (enabled: boolean) => {
    keepAwake.state = { ...keepAwake.state, enabled, active: enabled };
    return keepAwake.state;
  }),
  setRemoteAccessAllowed: vi.fn(async () => keepAwake.state),
};

async function renderPanel({ strictMode = false, billingEnabled = false } = {}) {
  await page.viewport(900, 1100);
  const queryClient = new QueryClient();
  const panel = (
    <div
      className="mx-auto max-w-2xl bg-background px-6 py-8 text-foreground"
      // The app theme sets the accent at runtime; pin one so screenshots show switch state.
      style={{ "--color-text-accent": "#0169cc" } as CSSProperties}
    >
      <h1 className="mb-8 text-xl font-medium tracking-tight">Connections</h1>
      <ConnectionsSettingsPanel active billingEnabled={billingEnabled} />
    </div>
  );
  return render(
    <QueryClientProvider client={queryClient}>
      {strictMode ? <StrictMode>{panel}</StrictMode> : panel}
    </QueryClientProvider>,
  );
}

const CREATE_CALLS = () =>
  fixture.request.mock.calls.filter(([request]) => request.operation === "create-code");

beforeEach(() => {
  fixture.state.allowConnections = true;
  fixture.state.approved = false;
  fixture.state.rejected = false;
  fixture.state.codesCreated = 0;
  fixture.state.codeFailuresRemaining = 0;
  fixture.state.deviceInfoFailuresRemaining = 0;
  fixture.state.sshProblem = undefined;
  fixture.state.sshHostPaired = false;
  fixture.state.sshSetupSucceeds = false;
  fixture.state.sshCopyGate = null;
  fixture.state.sshUpdateReady = false;
  fixture.state.deviceRegistration = "ready";
  fixture.state.deviceRegistrationFailuresRemaining = 0;
  fixture.state.deviceRecoveryChecks = 0;
  fixture.state.listGate = null;
  fixture.state.revoked = [];
  fixture.state.connected = false;
  fixture.request.mockClear();
  fixture.billingStatus.mockReset();
  fixture.navigate.mockClear();
  fixture.confirm.mockReset().mockResolvedValue(true);
  fixture.disconnect.mockClear();
  fixture.recover.mockReset();
  fixture.toast.mockClear();
  fixture.connectHost.mockClear();
  keepAwake.state = { enabled: false, active: false, onBattery: false };
  keepAwake.setEnabled.mockClear();
  keepAwake.setRemoteAccessAllowed.mockClear();
  (window as { desktopBridge?: unknown }).desktopBridge = { keepAwake };
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.recover.mockReset();
  for (const session of readWorkspaceSessions()) removeWorkspaceSession(session.host.hostId);
  delete (window as { desktopBridge?: unknown }).desktopBridge;
  document.documentElement.classList.remove("dark");
});

describe("Connections settings", () => {
  async function openAddSshHost() {
    await renderPanel();
    await page.getByRole("radio", { name: "SSH" }).click();
    await page.getByRole("button", { name: "Add host" }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("radio", { name: /sandbox/ })).toBeChecked();
    await expect.element(dialog.getByText("dev@10.0.4.21")).toBeVisible();
    return dialog;
  }

  it("stops before installing when the host key is not trusted and keeps the chosen host", async () => {
    fixture.state.sshProblem = "host-key-unknown";
    const dialog = await openAddSshHost();
    await dialog.getByRole("button", { name: "Set up sandbox" }).click();

    await expect.element(dialog.getByText(/trust sandbox’s host key yet/)).toBeVisible();
    await expect.element(dialog.getByText("Nothing was changed on the host.")).toBeVisible();
    await expect.element(dialog.getByText("ssh sandbox", { exact: true })).toBeVisible();
    expect(fixture.request).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "add-ssh-host" }),
      expect.anything(),
    );

    await dialog.getByRole("button", { name: "Back" }).click();
    await expect.element(dialog.getByRole("radio", { name: /sandbox/ })).toBeChecked();
  });

  it("names the missing host requirements instead of a generic setup error", async () => {
    fixture.state.sshProblem = "missing-tools";
    const dialog = await openAddSshHost();
    await dialog.getByRole("button", { name: "Set up sandbox" }).click();
    await expect.element(dialog.getByText("sandbox needs tar, flock")).toBeVisible();
    const popup = document.querySelector("[role=dialog]")!;
    const retry = [...popup.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    expect(retry.getBoundingClientRect().bottom).toBeLessThan(popup.getBoundingClientRect().bottom);
  });

  it("reports an install failure on the install step after the host check passes", async () => {
    const dialog = await openAddSshHost();
    await dialog.getByRole("button", { name: "Set up sandbox" }).click();

    await expect
      .element(dialog.getByText("The Synara runtime did not become ready on the SSH host."))
      .toBeVisible();
    await expect.element(dialog.getByText("Ubuntu 24.04 · x86_64")).toBeVisible();
    await expect.element(dialog.getByText("Fix the problem below, then try again.")).toBeVisible();
    const operations = fixture.request.mock.calls.map(([request]) => request.operation);
    expect(operations.indexOf("probe-ssh-host")).toBeLessThan(operations.indexOf("add-ssh-host"));
  });

  it("retries only the connection when setup finished but connecting failed", async () => {
    fixture.state.sshSetupSucceeds = true;
    const dialog = await openAddSshHost();
    await dialog.getByRole("button", { name: "Set up sandbox" }).click();

    await expect.element(dialog.getByText("The SSH forward closed.")).toBeVisible();
    await expect
      .element(dialog.getByText("The host is set up. Only connecting to it failed."))
      .toBeVisible();
    const setups = () =>
      fixture.request.mock.calls.filter(([request]) => request.operation === "add-ssh-host");
    expect(setups()).toHaveLength(1);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => fixture.connectHost.mock.calls.length).toBe(2);
    expect(setups()).toHaveLength(1);
  });

  it("shows the runtime copy's progress and copies before pairing", async () => {
    let finishCopy!: () => void;
    fixture.state.sshCopyGate = new Promise<void>((resolve) => {
      finishCopy = resolve;
    });
    const dialog = await openAddSshHost();
    await dialog.getByRole("button", { name: "Set up sandbox" }).click();

    await expect.element(dialog.getByText("40 of 80 MB", { exact: true })).toBeVisible();
    await expect
      .element(dialog.getByRole("progressbar", { name: "Copying to host · 40 of 80 MB" }))
      .toHaveAttribute("aria-valuenow", "50");
    const operations = () => fixture.request.mock.calls.map(([request]) => request.operation);
    expect(operations()).not.toContain("add-ssh-host");
    finishCopy();
    await expect.poll(() => operations()).toContain("add-ssh-host");
    expect(operations().indexOf("copy-ssh-runtime")).toBeLessThan(
      operations().indexOf("add-ssh-host"),
    );
  });

  it("lists paired SSH hosts in the SSH card with their destination and status", async () => {
    fixture.state.sshHostPaired = true;
    await renderPanel();
    await page.getByRole("radio", { name: "SSH" }).click();
    await expect.element(page.getByText("sandbox", { exact: true })).toBeVisible();
    await expect.element(page.getByText("dev@10.0.4.21")).toBeVisible();
    await expect.element(page.getByText("Connected", { exact: true })).toBeVisible();
  });

  it("restarts an SSH host onto the desktop's version after the user confirms", async () => {
    fixture.state.sshHostPaired = true;
    fixture.state.sshUpdateReady = true;
    await renderPanel();
    await page.getByRole("radio", { name: "SSH" }).click();
    await expect.element(page.getByText("Update ready")).toBeVisible();
    await page.getByRole("button", { name: "Restart to update" }).click();

    await expect
      .poll(() =>
        fixture.request.mock.calls.some(([request]) => request.operation === "restart-ssh-host"),
      )
      .toBe(true);
    expect(fixture.confirm).toHaveBeenCalledWith(expect.stringContaining("version 1.1.0"));
    expect(fixture.request).toHaveBeenCalledWith({
      operation: "restart-ssh-host",
      hostId: "ssh-sandbox",
      environmentId: "env_sandbox",
    });
  });

  it("selects a free-form host when typing an alias that is not in the SSH config", async () => {
    const dialog = await openAddSshHost();
    await dialog.getByRole("textbox", { name: "Other alias or host name" }).fill("build-box");
    await expect.element(dialog.getByRole("radio", { name: /sandbox/ })).not.toBeChecked();
    await expect.element(dialog.getByRole("button", { name: "Set up build-box" })).toBeEnabled();
  });

  function registerConnectedWorkspace() {
    fixture.state.connected = true;
    const session = addWorkspaceSession({
      hostId: "11111111-1111-4111-8111-111111111111",
      hostName: "Studio Mac mini",
      wsPath: "/ws/remote/11111111-1111-4111-8111-111111111111",
      executionScope: {
        environmentId: "env_studio",
        accountAuthority: "https://account.example.test/api/v1",
        userId: "user-1",
        organizationId: "org-1",
        channel: "dev",
      },
    });
    updateWorkspaceSession(session.host.executionScope.environmentId, {
      navigation: {
        browseFolders: vi.fn(),
        createProject: vi.fn(),
        newChat: vi.fn(),
        createChat: vi.fn(),
        openTerminal: vi.fn(),
        openProject: vi.fn(),
        navigate: vi.fn(),
        recover: fixture.recover,
      },
    });
  }

  async function chooseHostAction(action: "Disconnect" | "Forget pairing") {
    await renderPanel();
    await page.getByRole("radio", { name: "Control other devices" }).click();
    await page.getByRole("button", { name: "More actions for Studio Mac mini" }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  }

  async function openAddComputer() {
    await renderPanel();
    await page.getByRole("radio", { name: "Control other devices" }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    return page.getByRole("dialog", { name: "Add a computer" });
  }

  it.each(["Disconnect", "Forget pairing"] as const)(
    "keeps backend access available when draft recovery fails before %s",
    async (action) => {
      registerConnectedWorkspace();
      fixture.recover.mockImplementation(() => {
        throw new Error("Recovery storage is full.");
      });
      await chooseHostAction(action);
      await vi.waitFor(() =>
        expect(fixture.toast).toHaveBeenCalledWith({
          type: "error",
          title: "Could not preserve editor drafts",
          description: "Copy or export unsaved text before disconnecting this computer.",
        }),
      );
      expect(fixture.disconnect).not.toHaveBeenCalled();
      expect(fixture.request).not.toHaveBeenCalledWith({
        operation: "forget-host",
        environmentId: "env_studio",
      });
      expect(readWorkspaceSessions()).toHaveLength(1);
    },
  );

  it.each(["Disconnect", "Forget pairing"] as const)(
    "removes the workspace after %s even when its saved list cannot be written",
    async (action) => {
      registerConnectedWorkspace();
      const recovery = fixture.recover;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("Session storage is full.");
      });
      await chooseHostAction(action);
      await vi.waitFor(() => expect(readWorkspaceSessions()).toHaveLength(0));
      expect(recovery).toHaveBeenCalledOnce();
      const backendOrder =
        action === "Disconnect"
          ? fixture.disconnect.mock.invocationCallOrder[0]
          : fixture.request.mock.invocationCallOrder[
              fixture.request.mock.calls.findIndex(
                ([request]) => request.operation === "forget-host",
              )
            ];
      expect(recovery.mock.invocationCallOrder[0]).toBeLessThan(backendOrder!);
      expect(fixture.toast).toHaveBeenCalledWith({
        type: "warning",
        title: "Connection closed",
        description: "This window could not update its saved computer list.",
      });
      expect(sessionStorage.getItem("synara:workspace-connections:v1:controller")).toBeNull();
    },
  );

  it("lists trusted devices with their last connection and switches tabs", async () => {
    await renderPanel();
    await expect.element(page.getByText("iOS 27.0.1 iPhone")).toBeVisible();
    await expect.element(page.getByText("Last connected 19h ago")).toBeVisible();
    await expect.element(page.getByText("Never connected")).toBeVisible();
    await expect
      .element(page.getByText("Emanuele’s MacBook is waiting for approval"))
      .toBeVisible();

    await page.getByRole("radio", { name: "Control other devices" }).click();
    await expect.element(page.getByText("Studio Mac mini", { exact: true })).toBeVisible();
    await expect.element(page.getByText("MacBook", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("This MacBook", { exact: true })).not.toBeInTheDocument();
    expect(page.getByRole("button", { name: "Connect", exact: true }).elements()).toHaveLength(1);
    await expect.element(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();

    await page.getByRole("radio", { name: "SSH" }).click();
    await expect.element(page.getByText("Port forwarding")).toBeVisible();
    await page.getByRole("button", { name: "Enter a code" }).click();
    expect(fixture.navigate).toHaveBeenCalledWith({ to: "/link" });
  });

  it("preserves a pairing code and allows a retry when this computer's identity cannot load", async () => {
    fixture.state.deviceInfoFailuresRemaining = 1;
    const dialog = await openAddComputer();
    const code = dialog.getByRole("textbox", { name: "Pairing code" });
    const find = dialog.getByRole("button", { name: "Find computer" });
    await code.fill("ABCD-2345");
    await expect.element(find).toBeEnabled();
    await find.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Could not prepare this computer for pairing.");
    await expect
      .element(dialog.getByRole("button", { name: "Re-register this computer" }))
      .not.toBeInTheDocument();
    await expect.element(code).toHaveValue("ABCD-2345");
    expect(fixture.request).not.toHaveBeenCalledWith({
      operation: "redeem-code",
      code: "ABCD-2345",
    });

    await find.click();
    await expect.element(dialog.getByText("Remote computer", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("controller-key", { exact: true })).toBeVisible();
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  });

  it("re-registers a revoked computer only with confirmation and keeps its pairing code for the next Find", async () => {
    fixture.state.deviceRegistration = "revoked";
    fixture.state.deviceRegistrationFailuresRemaining = 1;
    fixture.confirm.mockResolvedValueOnce(false);
    const dialog = await openAddComputer();
    const code = dialog.getByRole("textbox", { name: "Pairing code" });
    const find = dialog.getByRole("button", { name: "Find computer" });
    const register = dialog.getByRole("button", { name: "Re-register this computer" });
    const redeemRequest = { operation: "redeem-code", code: "ABCD-2345" };
    await code.fill("ABCD-2345");
    await find.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("device key was revoked");
    await expect.element(find).not.toBeInTheDocument();

    await register.click();
    await expect.element(register).toBeEnabled();
    expect(fixture.confirm).toHaveBeenCalledWith(expect.stringContaining("need to pair again"));
    expect(fixture.request).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "re-register-device" }),
    );

    await register.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Could not re-register");
    await expect.element(code).toHaveValue("ABCD-2345");

    await find.click();
    await register.click();
    await expect
      .element(dialog.getByRole("status"))
      .toHaveTextContent("New device identity registered");
    expect(fixture.request).toHaveBeenCalledWith({
      operation: "re-register-device",
      recoveryId: "00000000-0000-4000-8000-000000000002",
    });
    expect(fixture.request).not.toHaveBeenCalledWith(redeemRequest);
    await expect.element(code).toHaveValue("ABCD-2345");

    await find.click();
    await expect.element(dialog.getByText("redeemed-key", { exact: true })).toBeVisible();
    await expect
      .element(dialog.getByText("replacement-key", { exact: true }))
      .not.toBeInTheDocument();
    expect(fixture.request).toHaveBeenCalledWith(redeemRequest);
  });

  it("turns connections off through the owner switch and tells the desktop", async () => {
    await renderPanel();
    const allow = page.getByRole("switch", { name: "Allow connections" });
    await expect.element(allow).toBeChecked();
    await vi.waitFor(() => expect(keepAwake.setRemoteAccessAllowed).toHaveBeenCalledWith(true));
    await allow.click();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith({
        operation: "set-allow-connections",
        enabled: false,
      }),
    );
    await expect.element(allow).not.toBeChecked();
    await vi.waitFor(() => expect(keepAwake.setRemoteAccessAllowed).toHaveBeenCalledWith(false));
  });

  it("treats a host without the allow flag as allowing connections", async () => {
    fixture.state.allowConnections = undefined;
    await renderPanel();
    await expect.element(page.getByRole("switch", { name: "Allow connections" })).toBeChecked();
  });

  it.each(["none", "granted"] as const)(
    "offers the existing Subscription panel based on access (%s) while preserving pairing",
    async (access) => {
      fixture.billingStatus.mockResolvedValue({
        provider: "polar",
        environment: "production",
        available: true,
        access,
        subscriptionStatus: access === "granted" ? "active" : null,
        validUntil: null,
        cancelAtPeriodEnd: false,
        checkedAt: new Date().toISOString(),
        canCheckout: access === "none",
        canManage: access === "granted",
        plans: [
          { interval: "month", amountMinor: 999, currency: "USD" },
          { interval: "year", amountMinor: 7999, currency: "USD" },
        ],
      });
      await renderPanel({ billingEnabled: true });
      await vi.waitFor(() => expect(fixture.billingStatus).toHaveBeenCalledOnce());
      await expect.element(page.getByRole("button", { name: "Connect a device" })).toBeVisible();
      if (access === "none") {
        await expect.element(page.getByText("Synara Alto (Pro)", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "View Alto plans" }).click();
        expect(fixture.navigate).toHaveBeenCalledWith({
          to: "/settings",
          search: { section: "usage", target: "settings-synara-plan" },
        });
        expect(CREATE_CALLS()).toHaveLength(0);
        await expect
          .element(page.getByRole("button", { name: "Revoke access" }).first())
          .toBeVisible();
      } else {
        await expect
          .element(page.getByRole("button", { name: "View Alto plans" }))
          .not.toBeInTheDocument();
      }
    },
  );

  it("revokes a trusted device after confirmation", async () => {
    await renderPanel();
    await expect.element(page.getByText("Ada's iPad")).toBeVisible();
    await page.getByRole("button", { name: "Revoke access" }).nth(1).click();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith({
        operation: "revoke-device",
        deviceJkt: "ipad-jkt",
      }),
    );
    expect(fixture.confirm).toHaveBeenCalledOnce();
    await expect.element(page.getByText("Ada's iPad")).not.toBeInTheDocument();
  });

  it("waits for the host list and preserves a pending request before creating a code", async () => {
    let releaseList!: () => void;
    fixture.state.listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    try {
      await renderPanel({ strictMode: true });
      await page.getByRole("button", { name: "Connect a device", exact: true }).click();
      await expect.element(page.getByText("Creating a code…")).toBeVisible();
      expect(CREATE_CALLS()).toHaveLength(0);
    } finally {
      fixture.state.listGate = null;
      releaseList();
    }
    // Creating a code would withdraw the waiting request, so it comes first.
    await expect.element(page.getByRole("heading", { name: "Approve this device?" })).toBeVisible();
    await expect.element(page.getByText("Emanuele’s MacBook", { exact: true })).toBeVisible();
    expect(CREATE_CALLS()).toHaveLength(0);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith({
        operation: "approve",
        inviteId: "pending-fixture",
        deviceJkt: "Exact-requesting-device-fingerprint-123456789",
      }),
    );
    await expect
      .element(page.getByRole("img", { name: "Scan to connect to this computer" }))
      .toBeVisible();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/Expires in \d+:\d\d/)).toBeVisible();
    expect(CREATE_CALLS()).toHaveLength(1);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect
      .element(page.getByRole("heading", { name: /Connect a device to this/ }))
      .not.toBeInTheDocument();
    // Closing keeps the code redeemable: it is often closed to type the code on the phone.
    expect(
      fixture.request.mock.calls.filter(([request]) => request.operation === "cancel-invitation"),
    ).toHaveLength(0);
    await page.getByRole("button", { name: "Connect a device", exact: true }).click();
    await expect.element(page.getByText("EFGH-6789", { exact: true })).toBeVisible();
    expect(CREATE_CALLS()).toHaveLength(2);
  });

  it("reviews a waiting request without creating a code", async () => {
    await renderPanel({ strictMode: true });
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect.element(page.getByRole("heading", { name: "Approve this device?" })).toBeVisible();
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await expect.element(page.getByRole("heading", { name: "No requests waiting" })).toBeVisible();
    expect(fixture.request).toHaveBeenCalledWith({
      operation: "cancel-invitation",
      inviteId: "pending-fixture",
    });
    expect(CREATE_CALLS()).toHaveLength(0);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect
      .element(page.getByRole("heading", { name: "No requests waiting" }))
      .not.toBeInTheDocument();
  });

  it("shows the short code and this computer's fingerprint for another computer", async () => {
    fixture.state.approved = true;
    await renderPanel({ strictMode: true });
    await page.getByRole("button", { name: "Connect a device", exact: true }).click();
    await expect
      .element(page.getByRole("heading", { name: /Connect a device to this/ }))
      .toBeVisible();
    await page.getByRole("radio", { name: "Computer", exact: true }).click();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("img", { name: "Scan to connect to this computer" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Settings › Connections › Control other devices"))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Copy fingerprint", exact: true }))
      .toBeVisible();
  });

  it("withdraws the code on screen when a new one replaces it", async () => {
    fixture.state.approved = true;
    await renderPanel({ strictMode: true });
    await page.getByRole("button", { name: "Connect a device", exact: true }).click();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "New code", exact: true }).click();
    await expect.element(page.getByText("EFGH-6789", { exact: true })).toBeVisible();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).not.toBeInTheDocument();
    const operations = fixture.request.mock.calls.map(([request]) => request.operation);
    expect(operations.indexOf("cancel-invitation")).toBeLessThan(
      operations.lastIndexOf("create-code"),
    );
    expect(fixture.request).toHaveBeenCalledWith({
      operation: "cancel-invitation",
      inviteId: "qr-fixture",
    });
  });

  it("does not keep showing a withdrawn code when its replacement fails", async () => {
    fixture.state.approved = true;
    await renderPanel({ strictMode: true });
    await page.getByRole("button", { name: "Connect a device", exact: true }).click();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).toBeVisible();
    fixture.state.codeFailuresRemaining = 1;
    await page.getByRole("button", { name: "New code", exact: true }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.element(page.getByText("EFGH-6789", { exact: true })).toBeVisible();
  });

  it("can retry failed code creation without closing the dialog", async () => {
    fixture.state.approved = true;
    fixture.state.codeFailuresRemaining = 1;
    await renderPanel({ strictMode: true });
    await page.getByRole("button", { name: "Connect a device", exact: true }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(page.getByRole("button", { name: "Try again", exact: true }).elements()).toHaveLength(1);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.element(page.getByText("ABCD-2345", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("img", { name: "Scan to connect to this computer" }))
      .toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    // The failed attempt and the retry.
    expect(CREATE_CALLS()).toHaveLength(2);
  });

  // Keep awake moved to General › Power (KeepAwakeControls.browser.tsx covers it).
  it("leaves keep awake to General", async () => {
    await renderPanel();
    await expect.element(page.getByText("iOS 27.0.1 iPhone")).toBeVisible();
    await expect.element(page.getByText("Other settings")).not.toBeInTheDocument();
    expect(page.getByRole("switch", { name: /awake/i }).elements()).toHaveLength(0);
  });
});
