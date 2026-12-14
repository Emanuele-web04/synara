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
    read: vi.fn(async () => ({
      path: "/Users/test/.synara/skills/alpha/SKILL.md",
      directory: "/Users/test/.synara/skills/alpha",
      realPath: "/Users/test/.synara/skills/alpha/SKILL.md",
      contents: "---\nname: alpha\ndescription: Alpha skill\n---\n",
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
  dialogs: { pickFolder: vi.fn(async () => null) },
};

vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => api }));
vi.mock("~/store", () => ({
  useStore: (selector: (store: { projects: ReadonlyArray<typeof PROJECT> }) => unknown) =>
    selector({ projects: [PROJECT] }),
}));
vi.mock("~/focusedChatContext", () => ({
  useFocusedChatContext: () => ({ activeThread: null, activeProject: PROJECT }),
}));
vi.mock("~/lib/hosts/workspaceFrame", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/hosts/workspaceFrame")>()),
  readWorkspaceFrame: () => undefined,
}));

import { skillsQueryKeys } from "~/lib/skillsReactQuery";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { SkillsSettingsPanel } from "./SkillsSettingsPanel";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
beforeEach(() => {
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

  await page.getByRole("button", { name: "Alpha" }).click();
  await expect.element(page.getByText("On-disk copies")).toBeVisible();
  await vi.waitFor(() => {
    expect(api.skills.read).toHaveBeenCalledWith({
      path: "/Users/test/.synara/skills/alpha/SKILL.md",
      cwd: "/Users/test/repo",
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
  const source = await api.skills.read();
  queryClient.setQueryData(skillsQueryKeys.content("/Users/test/repo", source.path), {
    ...source,
    contents: "Changed on disk",
    version: "sha256:new",
  });
  await vi.waitFor(() =>
    expect(
      queryClient.getQueryData(skillsQueryKeys.content("/Users/test/repo", source.path)),
    ).toMatchObject({ version: "sha256:new" }),
  );
  await page.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() =>
    expect(api.skills.write).toHaveBeenCalledWith({
      target: { scope: "global", relativePath: "alpha" },
      contents: "Local edits",
      expectedVersion: "sha256:alpha",
    }),
  );
  await expect.element(editor).toHaveValue("Local edits");
});
