// Exercises the real remote chat menu, chooser, and durable retry from the browser.
// The controller RPC is intercepted so a committed response can be lost on demand.

import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  EnvironmentId,
  ProjectId,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  ThreadId,
  WS_METHODS,
  type AccountStatus,
  type ExecutionEnvironmentDescriptor,
  type ListHostConnectionsResponse,
  type RemoteThreadHandoffInput,
} from "@synara/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { accountStatusQueryOptions } from "../../lib/accountReactQuery";
import { adoptControlAccountScope } from "../../lib/hosts/controlQueryScope";
import { initializeExecutionContext } from "../../lib/hosts/executionContext";
import { connectionsQueryOptions } from "../../lib/hosts/queries";
import type { WorkspaceNavigation } from "../../lib/hosts/workspaceFrame";
import { deriveWorkspaceProjectThreadRows } from "../../lib/hosts/workspaceSidebar";
import {
  addWorkspaceSession,
  readWorkspaceSessions,
  removeWorkspaceSession,
  updateWorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import { useStore } from "../../store";
import { Sidebar, SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { RemoteThreadHandoffProvider } from "./RemoteThreadHandoffDialog";
import { WorkspaceProjectItem } from "./WorkspaceProjects";

const mock = vi.hoisted(() => ({ request: vi.fn(), listModels: vi.fn(), getConfig: vi.fn() }));
vi.mock("../../lib/hosts/connectionClients", async (actual) => ({
  ...(await actual<typeof import("../../lib/hosts/connectionClients")>()),
  getConnectionClients: () => ({
    controller: {
      getCompatibility: () => ({ capabilities: [REMOTE_THREAD_HANDOFF_CAPABILITY] }),
      request: mock.request,
    },
  }),
}));
vi.mock("../../nativeApi", async (actual) => ({
  ...(await actual<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => ({
    account: { status: () => mock.request(WS_METHODS.accountStatus) },
    server: { getConfig: mock.getConfig },
    provider: { listModels: mock.listModels },
  }),
  readNativeApi: () => undefined,
}));
vi.mock("@tanstack/react-router", async (actual) => ({
  ...(await actual<typeof import("@tanstack/react-router")>()),
  useLocation: ({ select }: { select: (location: { href: string }) => unknown }) =>
    select({ href: "/remote?environment=handoff-mini&path=%2Fhandoff-remote-thread" }),
}));

const descriptor = {
  environmentId: EnvironmentId.makeUnsafe("handoff-laptop"),
  label: "MacBook Air",
  channel: "dev",
  serverVersion: "1.1.0",
  platform: { os: "darwin", arch: "arm64" },
  capabilities: { remoteConnections: true, repositoryIdentity: true },
} satisfies ExecutionEnvironmentDescriptor;

it("retries the same paired checkout across a lost acknowledgement and refuses a remapped host", async () => {
  await page.viewport(900, 600);
  const account = {
    state: "signed-in",
    accountAuthority: "https://account.example",
    me: { id: "handoff-user", organization: { id: "handoff-org" } },
  } as AccountStatus;
  const host = {
    hostId: "paired-handoff-mini",
    hostName: "Mac mini",
    wsPath: "/ws/remote/paired-handoff-mini",
    executionScope: {
      environmentId: "handoff-mini",
      accountAuthority: "https://account.example",
      userId: "handoff-user",
      organizationId: "handoff-org",
      channel: "dev",
    },
  } as const;
  const sshHost = { ...host, hostId: "ssh:handoff-mini", wsPath: "/ws/remote/ssh%3Ahandoff-mini" };
  const connections = {
    pairedHosts: [sshHost, host].map(({ hostId, executionScope }) => ({
      hostId,
      environmentId: executionScope.environmentId,
    })),
    connections: [
      {
        ...host,
        state: "connected",
        transport: "cloudflare",
        startedAt: "2026-04-04T10:00:00.000Z",
        credentialExpiresAt: "2026-04-04T10:10:00.000Z",
      },
      {
        ...sshHost,
        state: "connected",
        transport: "ssh",
        startedAt: "2026-04-04T10:00:00.000Z",
        credentialExpiresAt: "2026-04-04T10:10:00.000Z",
      },
    ],
  } satisfies ListHostConnectionsResponse;
  initializeExecutionContext({ controller: descriptor, execution: descriptor, remote: null });
  adoptControlAccountScope(account);
  addWorkspaceSession(host);
  const localProject = {
    id: ProjectId.makeUnsafe("handoff-local-project"),
    kind: "project",
    name: "Atlas Web",
    cwd: "/Users/dev/Projects/atlas-web",
    remoteName: "",
    folderName: "checkout",
    localName: null,
    defaultModelSelection: null,
    expanded: true,
    scripts: [],
  } as const;
  useStore.setState({
    projects: [
      { ...localProject, scripts: [] },
      {
        ...localProject,
        id: ProjectId.makeUnsafe("handoff-unselected-project"),
        name: "Atlas Web Review",
        cwd: "/Users/dev/Projects/atlas-web-review",
        scripts: [],
      },
    ],
  });
  const remoteProject = {
    ...localProject,
    id: ProjectId.makeUnsafe("handoff-remote-project"),
    cwd: "/Users/dev/Work/atlas-web",
    section: "projects",
  } as const;
  const thread = {
    id: ThreadId.makeUnsafe("handoff-remote-thread"),
    projectId: remoteProject.id,
    title: "Fix calendar sync retries",
    modelSelection: { provider: "codex", model: "source-only" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: null,
    createdAt: "2026-04-04T10:00:00.000Z",
    latestTurn: null,
    latestUserMessageAt: "2026-04-04T10:05:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    status: null,
  } as const;
  const navigation: WorkspaceNavigation = {
    sidebar: {
      renameThread: vi.fn(),
      setThreadPinned: vi.fn(),
      setThreadSettled: vi.fn(),
      returnSnoozedThread: vi.fn(),
      archiveThread: vi.fn(),
      renameProject: vi.fn(),
      setProjectPinned: vi.fn(),
    },
    navigate: vi.fn(),
    newChat: vi.fn(),
    createChat: vi.fn(),
    openTerminal: vi.fn(),
    browseFolders: vi.fn(),
    createProject: vi.fn(),
    openProject: vi.fn(),
    recover: vi.fn(),
  };
  updateWorkspaceSession(host.executionScope.environmentId, {
    summary: {
      path: "/",
      state: "open",
      remoteThreadHandoff: true,
      projects: [remoteProject],
      threads: [thread],
    },
    navigation,
  });
  const session = readWorkspaceSessions()[0]!;
  const entry = { session, project: remoteProject, threads: [thread], key: "remote-project" };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(accountStatusQueryOptions().queryKey, account);
  queryClient.setQueryData(connectionsQueryOptions().queryKey, connections);
  mock.getConfig.mockResolvedValue({
    providers: [
      {
        provider: "codex",
        instanceId: "destination-codex",
        displayName: "Codex",
        available: true,
        authStatus: "authenticated",
      },
    ],
  });
  mock.listModels.mockResolvedValue({ models: [{ slug: "gpt-5.4", name: "GPT-5.4" }] });
  const requests: RemoteThreadHandoffInput[] = [];
  let liveConnections: ListHostConnectionsResponse = connections;
  mock.request.mockImplementation(async (method: string, input: RemoteThreadHandoffInput) => {
    if (method === WS_METHODS.accountStatus) return account;
    if (method === WS_METHODS.hostsListConnections) return liveConnections;
    if (method !== WS_METHODS.remoteThreadHandoff) throw new Error(`Unexpected request ${method}`);
    requests.push(input);
    if (requests.length === 1) throw new Error("Connection interrupted before acknowledgement.");
    return {
      operationId: input.operationId,
      environmentId: input.destination.environmentId,
      projectId: input.destination.projectId,
      threadId: "created-destination-thread",
    };
  });

  const mount = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <RemoteThreadHandoffProvider>
          <SidebarProvider>
            <Sidebar collapsible="none" className="min-h-svh px-2 py-4">
              <SidebarMenu>
                <WorkspaceProjectItem
                  entry={entry}
                  expanded
                  onToggle={() => {}}
                  threadRows={deriveWorkspaceProjectThreadRows({
                    entry,
                    sortOrder: "updated_at",
                    extraPages: 0,
                    activeThreadId: thread.id,
                  })}
                  onExtraPagesChange={() => {}}
                />
              </SidebarMenu>
            </Sidebar>
          </SidebarProvider>
        </RemoteThreadHandoffProvider>
      </QueryClientProvider>,
    );
  const openMenu = async () => {
    await page
      .getByRole("button", { name: `${thread.title}, ${host.hostName}` })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Continue on another computer" }).hover();
    await page.getByRole("menuitem", { name: "Atlas Web on MacBook Air" }).click();
  };

  let mounted = await mount();
  try {
    await openMenu();
    await expect
      .element(page.getByRole("group", { name: "Handoff summary" }))
      .toHaveTextContent(/Mac mini.*Fix calendar sync retries.*MacBook Air.*Atlas Web/);
    await expect.element(page.getByText(/unpushed commits and uncommitted changes/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Send handoff" })).toBeDisabled();
    await page.getByRole("combobox", { name: "Provider" }).click();
    await page.getByRole("option", { name: "Codex" }).click();
    await page.getByRole("combobox", { name: "Model" }).click();
    await page.getByRole("option", { name: "GPT-5.4" }).click();
    await page.getByRole("button", { name: "Send handoff" }).click();
    await expect
      .element(page.getByText(/Connection interrupted before acknowledgement/))
      .toBeVisible();
    expect(requests[0]).toMatchObject({
      mode: "workspace",
      source: { environmentId: "handoff-mini", threadId: thread.id },
      destination: {
        environmentId: "handoff-laptop",
        projectId: localProject.id,
        model: { provider: "codex", instanceId: "destination-codex", model: "gpt-5.4" },
      },
      controllerScope: { userId: "handoff-user", sourceHostId: host.hostId },
    });

    await mounted.unmount();
    mounted = await mount();
    await openMenu();
    liveConnections = {
      ...connections,
      pairedHosts: [
        ...connections.pairedHosts,
        { hostId: host.hostId, environmentId: "different-computer" },
      ],
    };
    await page.getByRole("button", { name: "Retry same handoff" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Reconnect Mac mini");
    expect(requests).toHaveLength(1);
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    liveConnections = {
      ...connections,
      connections: [
        {
          ...connections.connections[0]!,
          executionScope: { ...host.executionScope, organizationId: "different-workspace" },
        },
        connections.connections[1]!,
      ],
    };
    await openMenu();
    await page.getByRole("button", { name: "Retry same handoff" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Reconnect Mac mini");
    expect(requests).toHaveLength(1);
    liveConnections = connections;
    await page.getByRole("button", { name: "Retry same handoff" }).click();
    await expect.element(page.getByRole("button", { name: "Open destination chat" })).toBeVisible();
    expect(requests).toEqual([requests[0], requests[0]]);
    await page.getByRole("button", { name: "Start a new handoff" }).click();
    await expect.element(page.getByRole("button", { name: "Send handoff" })).toBeDisabled();
    expect(requests).toHaveLength(2);
  } finally {
    await mounted.unmount();
    removeWorkspaceSession(host.hostId);
    useStore.setState(useStore.getInitialState(), true);
    adoptControlAccountScope({ state: "signed-out" });
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("synara:remote-thread-handoff:v1:")) localStorage.removeItem(key);
    }
    queryClient.clear();
  }
});
