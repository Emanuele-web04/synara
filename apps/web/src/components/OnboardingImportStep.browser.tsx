import "../index.css";

import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ListProjectImportsResult,
  type ProjectImportProject,
} from "@synara/contracts";
import { page } from "vitest/browser";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { Dialog, DialogPopup } from "./ui/dialog";
import { resolveOnboardingImportOffer } from "../onboarding/logic";
import { ImportStep } from "../onboarding/steps/ImportStep";
import { useOnboardingImportScan } from "../onboarding/useOnboardingImportScan";

const api = vi.hoisted(() => ({
  listProjectImports: vi.fn(),
  listProjectImportThreads: vi.fn(),
  importProject: vi.fn(),
  getShellSnapshot: vi.fn(),
}));
vi.mock("../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../nativeApi")>()),
  ensureNativeApi: () => ({ orchestration: api }),
}));

const RECENT = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
const codex = ProviderInstanceId.makeUnsafe("codex");

function project(key: string, recommended: boolean): ProjectImportProject {
  return {
    key,
    title: key,
    workspaceRoot: `/code/${key}`,
    directoryExists: true,
    existingProjectId: null,
    providers: ["codex"],
    lastActiveAt: RECENT,
    threadCount: 1,
    archivedCount: 0,
    importedCount: 0,
    pendingByAccount: [{ providerInstanceId: codex, active: 1, archived: 0 }],
    worktreeCount: 0,
    recommended,
    suggestedWorkspaceRoot: null,
    threads: [
      {
        key: `${key}-thread`,
        provider: "codex",
        providerInstanceId: codex,
        externalId: `${key}-native`,
        title: `${key} chat`,
        cwd: `/code/${key}`,
        createdAt: RECENT,
        updatedAt: RECENT,
        archived: false,
        alreadyImported: false,
      },
    ],
  };
}

const found: ListProjectImportsResult = {
  sources: [
    {
      provider: "codex",
      providerInstanceId: codex,
      sourceHome: "~/.codex",
      enabled: true,
      sessionCount: 3,
      projectCount: 3,
      sharedWith: [],
      truncated: false,
      error: null,
      // Another account could continue these copies; onboarding keeps the default.
      destinations: [
        { providerInstanceId: codex },
        { providerInstanceId: ProviderInstanceId.makeUnsafe("codex_work"), accountLabel: "Work" },
      ],
    },
  ],
  projects: [project("synara", true), project("habit-tracker", true), project("old-tool", false)],
};

/** The slice of the onboarding flow around the import step. */
function ImportStepHarness(props: { readonly onBusyChange: (busy: boolean) => void }) {
  const scan = useOnboardingImportScan(["codex"]);
  const offered = resolveOnboardingImportOffer({ importProviderConnected: true, scan: scan.scan });
  return (
    <Dialog open>
      <DialogPopup fullScreen showCloseButton={false}>
        {offered ? (
          <ImportStep
            number="03"
            onMac
            amount={(count) => String(count)}
            scan={scan}
            onBack={vi.fn()}
            onNext={vi.fn()}
            onChooseWhich={vi.fn()}
            onBusyChange={props.onBusyChange}
          />
        ) : (
          <p>Next step</p>
        )}
      </DialogPopup>
    </Dialog>
  );
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  api.listProjectImports.mockReset();
  api.listProjectImportThreads.mockReset();
  api.importProject.mockReset();
  api.getShellSnapshot.mockReset().mockRejectedValue(new Error("offline"));
});

it("offers the recent projects found on this Mac and imports them with progress in place", async () => {
  api.listProjectImports.mockResolvedValue(found);
  api.importProject
    .mockResolvedValueOnce({
      projectId: ProjectId.makeUnsafe("synara"),
      threadId: ThreadId.makeUnsafe("copy"),
      status: "imported",
    })
    .mockRejectedValueOnce(new Error("Provider unavailable"));
  const onBusyChange = vi.fn();
  await render(<ImportStepHarness onBusyChange={onBusyChange} />);

  await expect.element(page.getByText("3 projects are already on this Mac.")).toBeVisible();
  expect(api.listProjectImports).toHaveBeenCalledWith({ providers: ["codex"], threadLimit: 20 });
  await expect.element(page.getByText("~/.codex")).toBeVisible();
  await expect.element(page.getByText("1 older, not selected")).toBeVisible();
  await page.getByRole("button", { name: "Import 2 recent projects" }).click();

  await expect.element(page.getByRole("button", { name: "Retry failed (1)" })).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent("1 imported or already present");
  await expect.element(page.getByRole("button", { name: /Continue/ })).toBeEnabled();
  expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual([
    "synara-thread",
    "habit-tracker-thread",
  ]);
  expect(page.getByRole("button", { name: /^Continues with/ }).elements()).toHaveLength(0);
  expect(
    api.importProject.mock.calls.every(
      ([input]) => input.destinationProviderInstanceId === undefined,
    ),
  ).toBe(true);
  expect(onBusyChange).toHaveBeenCalledWith(true);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  // The step stays put after the batch rescans, even though fewer projects are left.
  await vi.waitFor(() => expect(api.listProjectImports).toHaveBeenCalledTimes(2));
});

it.each([
  [
    "nothing is found",
    () => api.listProjectImports.mockResolvedValue({ sources: [], projects: [] }),
  ],
  ["the scan fails", () => api.listProjectImports.mockRejectedValue(new Error("No access"))],
])("skips the step silently when %s", async (_case, arrange) => {
  arrange();
  await render(<ImportStepHarness onBusyChange={vi.fn()} />);
  await expect.element(page.getByText("Next step")).toBeVisible();
  expect(page.getByRole("button", { name: /recent projects/ }).elements()).toHaveLength(0);
});
