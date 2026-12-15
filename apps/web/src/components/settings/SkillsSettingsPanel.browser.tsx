// FILE: SkillsSettingsPanel.browser.tsx
// Purpose: Drives the skill manager against a stubbed native API: inventory render,
//          visibility patch, create dialog, and detail read.
// Layer: Settings UI browser tests

import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import {
  DEFAULT_SERVER_SETTINGS,
  type SkillInventoryResult,
  type ServerSettings,
} from "@synara/contracts";

const PROJECT = {
  kind: "project",
  id: "proj_1",
  cwd: "/Users/test/repo",
  name: "repo",
  localName: null,
} as const;

const inventory: SkillInventoryResult = {
  entries: [
    {
      key: "alpha",
      name: "alpha",
      description: "Alpha skill",
      disabled: false,
      activeCopyId: "global:synara:/Users/test/.synara/skills:alpha",
      issues: [],
      copies: [
        {
          id: "global:synara:/Users/test/.synara/skills:alpha",
          rootId: "global:synara:/Users/test/.synara/skills",
          name: "alpha",
          description: "Alpha skill",
          path: "/Users/test/.synara/skills/alpha/SKILL.md",
          directory: "/Users/test/.synara/skills/alpha",
          link: "real",
          scope: "global",
          origin: "synara",
          enabled: true,
          visible: true,
          writable: true,
          active: true,
          version: "sha256:alpha",
          sizeBytes: 120,
          issues: [],
        },
      ],
    },
    {
      key: "beta",
      name: "beta",
      description: "Beta provider skill",
      disabled: false,
      activeCopyId: "global:agents:/Users/test/.agents/skills:beta",
      issues: [],
      copies: [
        {
          id: "global:agents:/Users/test/.agents/skills:beta",
          rootId: "global:agents:/Users/test/.agents/skills",
          name: "beta",
          description: "Beta provider skill",
          path: "/Users/test/.agents/skills/beta/SKILL.md",
          directory: "/Users/test/.agents/skills/beta",
          link: "real",
          scope: "global",
          origin: "agents",
          enabled: true,
          visible: true,
          writable: false,
          active: true,
          version: "sha256:beta",
          sizeBytes: 100,
          issues: [],
        },
      ],
    },
  ],
  roots: [
    {
      id: "global:synara:/Users/test/.synara/skills",
      origin: "synara",
      scope: "global",
      path: "/Users/test/.synara/skills",
      state: "present",
      writable: true,
      skillCount: 1,
      issues: [],
    },
    {
      id: "global:agents:/Users/test/.agents/skills",
      origin: "agents",
      scope: "global",
      path: "/Users/test/.agents/skills",
      state: "present",
      writable: false,
      skillCount: 1,
      issues: [],
    },
  ],
  diagnostics: [],
  disabled: { global: [], project: [] },
  synaraSkillsDir: "/Users/test/.synara/skills",
  generatedAt: new Date(0).toISOString(),
};

const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  skills: { disabled: [], projectDisabled: {} },
};

const api = {
  skills: {
    getInventory: vi.fn(async () => inventory),
    listTrash: vi.fn(async () => ({
      items: [
        {
          id: "record",
          relativePath: "alpha",
          version: "v1",
          deletedAt: "2026-01-01T01:00:00.000Z",
        },
      ],
      unavailable: 0,
    })),
    restore: vi.fn(async () => ({})),
    delete: vi.fn(async () => {
      throw new Error("Delete failed for this run.");
    }),
    read: vi.fn(async (input?: { path: string }) => ({
      path: "/Users/test/.synara/skills/alpha/SKILL.md",
      directory: "/Users/test/.synara/skills/alpha",
      realPath: "/Users/test/.synara/skills/alpha/SKILL.md",
      contents: input?.path.includes(".codex")
        ? "# Provider copy"
        : "---\nname: alpha\ndescription: Alpha skill\n---\n",
      version: "sha256:alpha",
      link: "real" as const,
      writable: true,
      sizeBytes: 120,
    })),
    write: vi.fn(async () => {
      throw new Error("Changed on disk");
    }),
    create: vi.fn(async () => ({
      path: "/Users/test/.synara/skills/beta/SKILL.md",
      directory: "/Users/test/.synara/skills/beta",
      version: "sha256:beta",
    })),
    import: vi.fn(async () => ({
      path: "/Users/test/.synara/skills/beta/SKILL.md",
      directory: "/Users/test/.synara/skills/beta",
      warnings: [],
    })),
  },
  server: {
    updateSettings: vi.fn(async () => settings),
  },
  shell: { showInFolder: vi.fn(async () => undefined) },
  dialogs: { confirm: vi.fn(async () => true), pickFolder: vi.fn(async () => null) },
};

vi.mock("~/lib/chatProjects", () => ({ ensureHomeChatProject: vi.fn() }));
vi.mock("~/hooks/useHandleNewThread", () => ({ useHandleNewThread: () => ({}) }));
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => api }));
vi.mock("~/store", () => ({
  useStore: (selector: (store: unknown) => unknown) =>
    selector({
      projects: [PROJECT],
      threadShellById: {
        work: {
          projectId: PROJECT.id,
          modelSelection: { provider: "codex", instanceId: "codex_work" },
        },
      },
    }),
}));
vi.mock("~/components/Sidebar.uiState", () => ({
  readSidebarUiState: () => ({ lastThreadRoute: { threadId: "work" } }),
}));
vi.mock("~/lib/hosts/workspaceFrame", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/hosts/workspaceFrame")>()),
  readWorkspaceFrame: () => undefined,
}));

import { serverQueryKeys } from "~/lib/serverReactQuery";
import { SkillsSettingsPanel } from "./SkillsSettingsPanel";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
function clearTestDrafts() {
  for (const name of Object.keys(sessionStorage)) {
    if (name.includes("skill-draft:v1:")) sessionStorage.removeItem(name);
  }
}
beforeEach(() => {
  clearTestDrafts();
  queryClient.clear();
  queryClient.setQueryData(serverQueryKeys.settings(), settings);
});

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <SkillsSettingsPanel />
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  clearTestDrafts();
  vi.clearAllMocks();
});

it("renders the inventory, toggles visibility, opens details, and creates a skill", async () => {
  await page.viewport(1280, 900);
  await render(<Harness />);

  await expect.element(page.getByText("Alpha skill")).toBeVisible();
  expect(document.body.textContent).toContain("/Users/test/.synara/skills");

  const toggle = page.getByRole("switch", { name: "Show Alpha in the skill picker" });
  await toggle.click();
  await vi.waitFor(() => {
    expect(api.server.updateSettings).toHaveBeenCalledWith({
      skills: { disabled: ["alpha"], projectDisabled: {} },
    });
  });

  await page.getByRole("button", { name: "alpha", exact: true }).click();
  await expect.element(page.getByText("On-disk copies")).toBeVisible();
  await vi.waitFor(() => {
    expect(api.skills.read).toHaveBeenCalledWith({
      path: "/Users/test/.synara/skills/alpha/SKILL.md",
    });
  });

  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("button", { name: "Add skill" })).toBeVisible();
  await page.getByRole("button", { name: "Add skill" }).click();
  await page.getByLabelText("Name").fill("beta");
  await page.getByLabelText("Description").fill("Beta skill");
  await page.getByLabelText("Instructions").fill("Do the beta work.");
  await page.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() => {
    expect(api.skills.create).toHaveBeenCalledWith({
      target: { scope: "global", relativePath: "beta" },
      contents: expect.stringContaining('name: "beta"'),
    });
  });

  await page.getByRole("button", { name: "Skill actions" }).nth(1).click();
  await page.getByText("Copy to portable library").click();
  await vi.waitFor(() => {
    expect(api.skills.import).toHaveBeenCalledWith({
      sourcePath: "/Users/test/.agents/skills/beta",
      target: { scope: "global", relativePath: "beta" },
    });
  });
});

it("updates validation as a rejected skill name and description are corrected", async () => {
  await page.viewport(1280, 900);
  await render(<Harness />);
  await page.getByRole("button", { name: "Add skill" }).click();
  const name = page.getByLabelText("Name");
  const description = page.getByLabelText("Description");
  await name.fill("Invalid name");
  await description.fill("x".repeat(4097));
  await page.getByRole("button", { name: "Save" }).click();
  const error = page.getByRole("alert");
  await expect.element(error).toHaveTextContent("Use lowercase letters, numbers, and dashes.");
  await name.fill("valid-name");
  await expect.element(error).toHaveTextContent("Use 4,096 characters or fewer.");
  await description.fill("Valid description");
  await expect.element(error).not.toBeInTheDocument();
  expect(api.skills.create).not.toHaveBeenCalled();
});

it("fits a narrow viewport without horizontal overflow", async () => {
  await page.viewport(360, 800);
  await render(<Harness />);
  await expect.element(page.getByText("Alpha skill")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  await expect.element(page.getByRole("button", { name: "Add skill" })).toBeVisible();
});

it("requests the project scope when This project is selected", async () => {
  await page.viewport(1280, 900);
  await render(<Harness />);
  await page.getByRole("radio", { name: "This project" }).click();
  await vi.waitFor(() => {
    expect(api.skills.getInventory).toHaveBeenCalledWith({
      cwd: "/Users/test/repo",
      provider: "codex",
      instanceId: "codex_work",
    });
  });
});

it("keeps unsaved text and its original version across an external edit", async () => {
  await page.viewport(1280, 900);
  await render(<Harness />);
  await page.getByRole("button", { name: "Skill actions" }).first().click();
  await page.getByRole("menuitem", { name: /Edit/ }).click();
  const editor = page.getByRole("dialog").getByRole("textbox");
  await editor.fill("Local edits");
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Skill actions for alpha" }).click();
  await page.getByRole("menuitem", { name: /Edit/ }).click();
  await expect.element(editor).toHaveValue("Local edits");
  const source = await api.skills.read();
  api.skills.read.mockResolvedValueOnce({
    ...source,
    contents: "Changed on disk",
    version: "sha256:new",
  });
  const save = page.getByRole("button", { name: "Save" });
  await save.click();
  await vi.waitFor(() =>
    expect(api.skills.write).toHaveBeenCalledWith({
      target: { scope: "global", relativePath: "alpha" },
      contents: "Local edits",
      expectedVersion: "sha256:alpha",
    }),
  );
  await expect.element(editor).toHaveValue("Local edits");
  await expect.element(page.getByText("Changed on disk", { exact: true })).toBeVisible();
  await expect.element(save).toBeDisabled();
  await editor.fill("Local edits and disk changes");
  await page.getByRole("button", { name: "Continue with my draft" }).click();
  api.skills.read.mockResolvedValueOnce({
    ...source,
    contents: "Second external edit",
    version: "sha256:next",
  });
  await save.click();
  await vi.waitFor(() =>
    expect(api.skills.write).toHaveBeenLastCalledWith({
      target: { scope: "global", relativePath: "alpha" },
      contents: "Local edits and disk changes",
      expectedVersion: "sha256:new",
    }),
  );
  await expect.element(page.getByText("Second external edit", { exact: true })).toBeVisible();
  await expect.element(save).toBeDisabled();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect.element(editor).toHaveValue("Second external edit");
  expect(api.skills.write).toHaveBeenCalledTimes(2);
});

it("combines search with filters and previews provider priority without changing settings", async () => {
  await page.viewport(800, 850);
  await render(<Harness />);
  await expect.element(page.getByText("Alpha skill")).toBeVisible();
  await page.getByRole("combobox", { name: "Filter skills" }).click();
  await page.getByRole("option", { name: "Editable" }).click();
  await expect.element(page.getByText("Beta provider skill")).not.toBeInTheDocument();
  await page.getByRole("searchbox").fill("beta");
  await expect.element(page.getByText("No skills match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect.element(page.getByText("Beta provider skill")).toBeVisible();
  await page.getByRole("combobox", { name: "Preview provider priority" }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await vi.waitFor(() =>
    expect(api.skills.getInventory).toHaveBeenCalledWith({ provider: "codex" }),
  );
  expect(api.server.updateSettings).not.toHaveBeenCalled();
});

it("copies only a standalone Pi descriptor into the portable library", async () => {
  const beta = inventory.entries[1]!;
  const path = "/Users/test/.pi/agent/skills/beta.md";
  const copy = {
    ...beta.copies[0]!,
    origin: "pi" as const,
    path,
    directory: "/Users/test/.pi/agent/skills",
  };
  api.skills.getInventory.mockResolvedValueOnce({
    ...inventory,
    entries: [{ ...beta, copies: [copy] }],
  });
  await render(<Harness />);
  await page.getByRole("button", { name: "Skill actions" }).first().click();
  await page.getByRole("menuitem", { name: "Copy to portable library" }).click();
  await vi.waitFor(() =>
    expect(api.skills.import).toHaveBeenCalledWith({
      sourcePath: path,
      standalone: true,
      target: { scope: "global", relativePath: "beta" },
    }),
  );
});

it("explains an external link and excludes it from previews and comparisons", async () => {
  const alpha = inventory.entries[0]!;
  const link = {
    ...alpha.copies[0]!,
    id: "external",
    link: "symlink" as const,
    readable: false,
    writable: false,
    origin: "claude" as const,
  };
  api.skills.getInventory.mockResolvedValueOnce({
    ...inventory,
    entries: [
      { ...alpha, activeCopyId: link.id, copies: [link, { ...alpha.copies[0]!, active: false }] },
    ],
  });
  await render(<Harness />);
  await page.getByRole("button", { name: "Compare copies of alpha" }).click();
  await expect.element(page.getByText(/Preview unavailable/)).toBeVisible();
  expect(api.skills.read).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /Synara Shadowed/ }).click();
  await expect.element(page.getByRole("button", { name: "Compare files" })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(api.skills.read).toHaveBeenCalledTimes(1));
});

it("only offers file changes for the selected writable copy", async () => {
  const alpha = inventory.entries[0]!;
  const native = {
    ...alpha.copies[0]!,
    origin: "codex" as const,
    id: "native",
    providerInstanceId: "codex_work",
    writable: false,
    directory: "/Users/test/.codex/skills/alpha",
    path: "/Users/test/.codex/skills/alpha/SKILL.md",
  };
  api.skills.getInventory.mockResolvedValueOnce({
    ...inventory,
    entries: [
      {
        ...alpha,
        activeCopyId: native.id,
        copies: [native, { ...alpha.copies[0]!, active: false }],
      },
    ],
  });
  await page.viewport(800, 850);
  await render(<Harness />);
  await page.getByRole("button", { name: "Compare copies of alpha" }).click();
  expect(api.skills.getInventory).toHaveBeenCalledWith({
    provider: "codex",
    instanceId: "codex_work",
  });
  await vi.waitFor(() =>
    expect(api.skills.read).toHaveBeenCalledWith({ path: native.path, instanceId: "codex_work" }),
  );
  const edit = page.getByRole("button", { name: "Edit skill file" });
  await expect.element(edit).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Move to trash" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: /Synara Shadowed/ }).click();
  await expect.element(edit).toBeVisible();
  await vi.waitFor(() =>
    expect(api.skills.read).toHaveBeenCalledWith({ path: alpha.copies[0]!.path }),
  );
  await page.getByRole("button", { name: "Compare files" }).click();
  await expect.element(page.getByRole("combobox", { name: "Compare with" })).toBeVisible();
  await vi.waitFor(() => expect(document.querySelector("diffs-container")).toBeTruthy());
  await page.getByRole("button", { name: /Codex Active/ }).click();
  await expect.element(edit).not.toBeInTheDocument();
});

it("tracks the import path until the name is customized and resets replacement consent", async () => {
  await page.viewport(800, 850);
  await render(<Harness />);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const path = page.getByRole("textbox", { name: "Folder path" });
  const name = page.getByLabelText("Folder name");
  await path.fill("/tmp/r");
  await path.fill("/tmp/review");
  await expect.element(name).toHaveValue("review");
  const replace = page.getByRole("checkbox");
  await replace.click();
  await name.fill("custom");
  await expect.element(replace).not.toBeChecked();
  await path.fill("/tmp/release");
  await expect.element(name).toHaveValue("custom");
});

it("recovers a template draft in this tab, previews Markdown without fetching images, and discards it", async () => {
  await page.viewport(1024, 900);
  await render(<Harness />);
  const add = page.getByRole("button", { name: "Add skill" });
  await add.click();
  await page.getByRole("combobox", { name: "Start from template" }).click();
  await page.getByRole("option", { name: "handoff" }).click();
  await expect.element(page.getByLabelText("Name", { exact: true })).toHaveValue("handoff");
  await page
    .getByLabelText("Instructions")
    .fill("## Next steps\n\n- Check the tests\n\n![remote](https://example.invalid/photo)");
  await page.getByRole("radio", { name: "Preview" }).click();
  await expect.element(page.getByRole("heading", { name: "Next steps" })).toBeVisible();
  expect(document.querySelector('img[src*="example.invalid"]')).toBeNull();
  await page.getByRole("button", { name: "Keep draft" }).click();
  await add.click();
  await expect.element(page.getByText("Draft recovered")).toBeVisible();
  await expect.element(page.getByLabelText("Name", { exact: true })).toHaveValue("handoff");
  api.dialogs.confirm.mockResolvedValueOnce(false);
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect.element(page.getByLabelText("Name", { exact: true })).toHaveValue("handoff");
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect.element(page.getByLabelText("Name", { exact: true })).toHaveValue("");
  expect(api.skills.create).not.toHaveBeenCalled();
});

it("applies one visibility update only to the current source results", async () => {
  await page.viewport(900, 850);
  await render(<Harness />);
  await expect.element(page.getByText("Alpha skill")).toBeVisible();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all results" }).click();
  await expect.element(page.getByText("Selected · 2")).toBeVisible();
  await page.getByRole("combobox", { name: "Skill source" }).click();
  await page.getByRole("option", { name: /Synara/ }).click();
  await expect.element(page.getByText("Selected · 0")).toBeVisible();
  await page.getByRole("button", { name: "Select all results" }).click();
  await page.getByRole("button", { name: "Hide from picker" }).click();
  await vi.waitFor(() =>
    expect(api.server.updateSettings).toHaveBeenCalledWith({
      skills: { disabled: ["alpha"], projectDisabled: {} },
    }),
  );
  expect(api.server.updateSettings).toHaveBeenCalledTimes(1);
});

it("clears a failed delete when opening the confirmation for another skill", async () => {
  const alpha = inventory.entries[0]!;
  const copy = alpha.copies[0]!;
  const beta = {
    ...copy,
    id: "beta",
    name: "beta",
    directory: copy.directory.replace("alpha", "beta"),
    path: copy.path.replace("alpha", "beta"),
  };
  api.skills.getInventory.mockResolvedValueOnce({
    ...inventory,
    entries: [
      alpha,
      { ...alpha, key: "beta", name: "beta", activeCopyId: beta.id, copies: [beta] },
    ],
  });
  await page.viewport(1024, 900);
  await render(<Harness />);
  const actions = page.getByRole("button", { name: "Skill actions" });
  const remove = page.getByRole("menuitem", { name: "Move to trash" });
  await actions.nth(0).click();
  await remove.click();
  await page.getByRole("button", { name: "Move to trash" }).click();
  const failure = page.getByText("Delete failed for this run.");
  await expect.element(failure).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await actions.nth(1).click();
  await remove.click();
  await expect.element(page.getByText("Delete Beta?")).toBeVisible();
  await expect.element(failure).not.toBeInTheDocument();
});

it("restores the original project target and refreshes trash", async () => {
  await page.viewport(900, 850);
  await render(<Harness />);
  await page.getByRole("radio", { name: "This project" }).click();
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await page.getByRole("button", { name: "Restore alpha" }).click();
  await expect.element(page.getByText("Restored alpha")).toBeVisible();
  expect(api.skills.listTrash).toHaveBeenCalledWith({ cwd: PROJECT.cwd });
  expect(api.skills.restore).toHaveBeenCalledWith({
    target: { scope: "project", cwd: PROJECT.cwd, relativePath: "alpha" },
    item: expect.objectContaining({ id: "record" }),
  });
});
