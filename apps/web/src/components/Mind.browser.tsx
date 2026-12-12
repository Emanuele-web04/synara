import "../index.css";
import { MindMemoryId, ProjectId, type MindMemory } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { Route } from "../routes/_chat.mind.index";

const state = vi.hoisted(() => ({
  authSession: {
    authenticated: true,
    role: "owner" as "owner" | "client" | undefined,
    auth: {
      policy: "desktop-managed-local",
      authEnabled: false,
      bootstrapMethods: ["desktop-bootstrap"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "synara-session",
    },
  } as {
    authenticated: boolean;
    role?: "owner" | "client";
    auth: {
      policy: string;
      authEnabled: boolean;
      bootstrapMethods: string[];
      sessionMethods: string[];
      sessionCookieName: string;
    };
  },
  projects: [] as Array<{ id: string; name: string }>,
  api: {
    list: vi.fn(),
    search: vi.fn(),
    history: vi.fn(),
    affirm: vi.fn(),
    forget: vi.fn(),
    update: vi.fn(),
    add: vi.fn(),
    profileGet: vi.fn(),
    profileSet: vi.fn(),
    projectSettingsGet: vi.fn(),
    projectSettingsSet: vi.fn(),
  },
}));
vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({
    mind: state.api,
    server: { getAuthSession: async () => state.authSession },
  }),
}));
vi.mock("~/store", () => ({
  useStore: (select: (value: { projects: unknown[] }) => unknown) =>
    select({ projects: state.projects }),
}));
vi.mock("~/components/SidebarHeaderNavigationControls", () => ({
  SidebarHeaderNavigationControls: () => null,
}));
vi.mock("~/components/RouteInsetSurface", () => ({
  RouteInsetSurface: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("~/hooks/useDesktopTopBarGutter", () => ({
  useDesktopTopBarTrafficLightGutterClassName: () => "",
  useDesktopTopBarWindowControlsGutterClassName: () => "",
}));
const memory: MindMemory = {
  memoryId: MindMemoryId.makeUnsafe("synthetic-memory"),
  projectId: ProjectId.makeUnsafe("synthetic-project"),
  text: "Project uses Bun",
  type: "semantic",
  weight: 0.6,
  accessCount: 0,
  pinned: false,
  createdAt: new Date().toISOString(),
  lastAccessedAt: new Date().toISOString(),
  provenance: { kind: "user" },
};
const result = (value = memory) => ({ memories: [value], count: 1, cap: 500 });
beforeEach(() => {
  vi.resetAllMocks();
  state.projects = [];
  state.authSession = {
    authenticated: true,
    role: "owner",
    auth: {
      policy: "desktop-managed-local",
      authEnabled: false,
      bootstrapMethods: ["desktop-bootstrap"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "synara-session",
    },
  };
  state.api.list.mockResolvedValue(result());
  state.api.search.mockResolvedValue(result());
  state.api.history.mockResolvedValue({ entries: [] });
  state.api.profileGet.mockResolvedValue(null);
  state.api.projectSettingsGet.mockImplementation(async ({ projectId }) => ({
    projectId,
    enabled: false,
  }));
  state.api.projectSettingsSet.mockImplementation(async (input) => input);
});
async function mount() {
  const View = Route.options.component;
  if (!View) throw new Error("Mind route has no component");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={client}>
      <View />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("Project uses Bun", { exact: true })).toBeVisible();
}

it("saves shared preferences independently of the selected project", async () => {
  state.projects = [{ id: memory.projectId, name: "Fixture project" }];
  state.api.profileSet.mockImplementation(async (input) => ({
    ...input,
    updatedAt: new Date().toISOString(),
  }));
  await mount();
  await page.getByText("Shared preferences across projects").click();
  const toggle = page.getByRole("switch", { name: "Share across projects" });
  await expect.element(toggle).not.toBeChecked();
  await page.getByRole("textbox", { name: "Shared profile text" }).fill("Use short answers");
  await toggle.click();
  await page.getByRole("button", { name: "Save shared profile" }).click();
  await vi.waitFor(() =>
    expect(state.api.profileSet).toHaveBeenCalledWith({
      projectId: null,
      text: "Use short answers",
      optedIn: true,
    }),
  );
  expect(state.api.projectSettingsSet).not.toHaveBeenCalled();
});

it("toggles the selected project's memory without clearing its saved entries", async () => {
  state.projects = [{ id: memory.projectId, name: "Fixture project" }];
  await mount();

  const toggle = page.getByRole("switch", { name: "Project memory" });
  await expect.element(toggle, { timeout: 2_000 }).toHaveAccessibleName("Project memory");
  await expect.element(toggle).toBeEnabled();
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  expect(state.api.projectSettingsSet).toHaveBeenNthCalledWith(1, {
    projectId: memory.projectId,
    enabled: true,
  });

  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
  expect(state.api.projectSettingsSet).toHaveBeenNthCalledWith(2, {
    projectId: memory.projectId,
    enabled: false,
  });
  await expect.element(page.getByText("Project uses Bun", { exact: true })).toBeVisible();
});
it("labels the recall switch and supports clicking its label and toggling by keyboard", async () => {
  state.projects = [{ id: memory.projectId, name: "Fixture project" }];
  await mount();

  const toggle = page.getByRole("switch", { name: /Include/ });
  await expect.element(toggle, { timeout: 2_000 }).toHaveAccessibleName("Include in recalls");
  await expect.element(toggle).not.toBeChecked();
  await page.getByText("Include in recalls", { exact: true }).click();
  await expect.element(toggle).toBeChecked();
  await expect.element(toggle).toHaveFocus();

  await userEvent.keyboard(" ");
  await expect.element(toggle).not.toBeChecked();
});
it("shows the full memory on narrow screens and only deletes the confirmed row", async () => {
  const { innerWidth, innerHeight } = window;
  onTestFinished(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(320, 640);
  const target = {
    ...memory,
    memoryId: MindMemoryId.makeUnsafe("second-memory"),
    weight: 0.5,
    text: "Project uses Bun to run the checkout integration tests in staging only. Production uses Node.",
  };
  state.projects = [{ id: memory.projectId, name: "Checkout" }];
  state.api.list.mockResolvedValue({ memories: [memory, target], count: 2, cap: 500 });
  await mount();

  const text = page.getByText(target.text, { exact: true }).element();
  expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
  const triggers = page.getByRole("button", { name: "Delete memory" });
  await triggers.nth(0).click();
  await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(triggers.nth(0)).toHaveFocus();
  expect(state.api.forget).not.toHaveBeenCalled();

  await triggers.nth(1).click();
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toHaveTextContent("Checkout");
  await expect.element(dialog).toHaveTextContent(target.text);
  expect(state.api.forget).not.toHaveBeenCalled();
  state.api.list.mockResolvedValue(result());
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.api.forget).toHaveBeenCalledExactlyOnceWith({
      projectId: target.projectId,
      memoryId: target.memoryId,
    }),
  );
  await expect.element(page.getByText(target.text, { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText(memory.text, { exact: true })).toBeVisible();
});

it("refreshes visible search results", async () => {
  await mount();
  await page.getByRole("textbox", { name: "Search memories" }).fill("Bun");
  await vi.waitFor(() => expect(state.api.search).toHaveBeenCalledTimes(1));
  const listCalls = state.api.list.mock.calls.length;
  state.api.search.mockResolvedValue(result({ ...memory, text: "Project uses Bun workspaces" }));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect
    .element(page.getByText("Project uses Bun workspaces", { exact: true }))
    .toBeVisible();
  expect(state.api.list).toHaveBeenCalledTimes(listCalls);
});
it("keeps search usable when the initial list request fails", async () => {
  state.api.list.mockRejectedValue(new Error("List request failed"));
  state.api.search.mockResolvedValue(result({ ...memory, text: "Search works independently" }));
  const View = Route.options.component!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={client}>
      <View />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("List request failed")).toBeVisible();
  await page.getByRole("textbox", { name: "Search memories" }).fill("independently");
  await expect.element(page.getByText("Search works independently", { exact: true })).toBeVisible();
  await expect.element(page.getByText("List request failed")).not.toBeInTheDocument();
});
it("keeps search usable while the initial list request is pending", async () => {
  state.api.list.mockImplementation(() => new Promise(() => {}));
  state.api.search.mockResolvedValue(result({ ...memory, text: "Search works while loading" }));
  const View = Route.options.component!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={client}>
      <View />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("Loading memories...")).toBeVisible();
  await page.getByRole("textbox", { name: "Search memories" }).fill("while loading");
  await expect.element(page.getByText("Search works while loading", { exact: true })).toBeVisible();
});
it("prevents a second pending affirm and refreshes open history after it settles", async () => {
  let finish: (() => void) | undefined;
  state.api.affirm.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(memory);
      }),
  );
  await mount();
  await page.getByRole("button", { name: "Show history" }).click();
  await vi.waitFor(() => expect(state.api.history).toHaveBeenCalledTimes(1));
  const affirm = page.getByRole("button", { name: "Still true" });
  await affirm.click();
  await expect.element(affirm).toBeDisabled();
  (affirm.element() as HTMLButtonElement).click();
  expect(state.api.affirm).toHaveBeenCalledTimes(1);
  state.api.history.mockResolvedValue({
    entries: [{ op: "confirm", actor: { kind: "user" }, createdAt: new Date().toISOString() }],
  });
  finish?.();
  await expect.element(page.getByText(/Confirmed ·/)).toBeVisible();
  await expect.element(affirm).toBeEnabled();
});

it("bounds pasted searches before sending an RPC", async () => {
  await mount();
  await page.getByRole("textbox", { name: "Search memories" }).fill("x".repeat(300));
  await vi.waitFor(() => expect(state.api.search).toHaveBeenCalled());
  expect(state.api.search.mock.calls[0]?.[0].query.length).toBe(200);
});
it("keeps every affirm row disabled while a confirmation is pending", async () => {
  state.api.list.mockResolvedValue({
    memories: [
      memory,
      { ...memory, memoryId: MindMemoryId.makeUnsafe("second-memory"), text: "Second fact" },
    ],
    count: 2,
    cap: 500,
  });
  state.api.affirm.mockImplementation(() => new Promise(() => {}));
  await mount();
  const buttons = page.getByRole("button", { name: "Still true" });
  await buttons.nth(0).click();
  await expect.element(buttons.nth(0)).toBeDisabled();
  await expect.element(buttons.nth(1)).toBeDisabled();
});
it("does not query owner-only Mind from a paired browser", async () => {
  state.authSession = { ...state.authSession, authenticated: true, role: "client" };
  const View = Route.options.component!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={client}>
      <View />
    </QueryClientProvider>,
  );
  await expect
    .element(page.getByText("Mind is available only to the workspace owner."))
    .toBeVisible();
  expect(state.api.list).not.toHaveBeenCalled();
  expect(state.api.search).not.toHaveBeenCalled();
});

it("loads Mind for a local auth-disabled owner without a browser session", async () => {
  state.authSession = {
    authenticated: false,
    auth: {
      policy: "desktop-managed-local",
      authEnabled: false,
      bootstrapMethods: ["desktop-bootstrap"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "synara-session",
    },
  };
  await mount();
  expect(state.api.list).toHaveBeenCalledOnce();
});

it("retains a rejected correction for retry and closes the editor after a successful save", async () => {
  const corrected = { ...memory, text: "Project uses Bun in development." };
  state.api.update
    .mockRejectedValueOnce(new Error("Duplicate memory"))
    .mockResolvedValueOnce(corrected);
  await mount();
  await page.getByRole("button", { name: "Edit memory" }).click();
  const editor = page.getByRole("textbox", { name: "Edit memory text" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await editor.fill(corrected.text);
  await save.click();
  await expect.element(save).toBeEnabled();
  await expect.element(editor).toHaveValue(corrected.text);
  state.api.list.mockResolvedValue(result(corrected));
  await save.click();
  await expect.element(editor).not.toBeInTheDocument();
  await expect.element(page.getByText(corrected.text, { exact: true })).toBeVisible();
  expect(state.api.update).toHaveBeenCalledTimes(2);
});

it("saves an owner memory only for an enabled project and keeps a rejected draft", async () => {
  state.projects = [{ id: memory.projectId, name: "Fixture project" }];
  state.api.add
    .mockRejectedValueOnce(new Error("Duplicate memory"))
    .mockResolvedValueOnce(undefined);
  await mount();
  const add = page.getByRole("button", { name: "Add memory", exact: true });
  await expect.element(add).toBeDisabled();
  await page.getByRole("switch", { name: "Project memory" }).click();
  await expect.element(add).toBeEnabled();
  await add.click();
  const editor = page.getByRole("textbox", { name: "New memory text" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect.element(save).toBeDisabled();
  await editor.fill(memory.text);
  await save.click();
  await expect.element(save).toBeEnabled();
  await expect.element(editor).toHaveValue(memory.text);
  const text = "Keep generated assets in the build directory";
  await editor.fill(text);
  state.api.list.mockResolvedValue(result({ ...memory, text }));
  await save.click();
  await expect.element(editor).not.toBeInTheDocument();
  await expect.element(page.getByText(text, { exact: true })).toBeVisible();
  expect(state.api.add).toHaveBeenLastCalledWith({
    projectId: memory.projectId,
    text,
    type: "semantic",
  });
});
