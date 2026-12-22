import {
  ListProjectImportsWireResult,
  ProjectId,
  ProviderInstanceId,
  type ProjectImportProject,
  type ProjectImportSourceSummary,
  type ProjectImportThread,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import { normalizeProjectImportCatalog } from "./normalizeCatalog";
import {
  effectiveProjectImportDestinations,
  forEachProjectImportItem,
  hasProjectImportDestinationChoice,
  pendingProjectImportCount,
  projectImportItemKey,
  projectImportPickItems,
  projectImportQueueItem,
  projectImportPickNeedsAllThreads,
  recommendedProjectImportPicks,
  selectedProjectImportCount,
  setProjectImportPicked,
  setProjectImportThreadPicked,
  visibleProjectImports,
  type ProjectImportScope,
} from "./logic";

function thread(
  key: string,
  overrides: Partial<ProjectImportThread> & Pick<ProjectImportThread, "provider">,
): ProjectImportThread {
  return {
    key,
    providerInstanceId: overrides.provider,
    externalId: key,
    title: key,
    cwd: "/code/synara",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    archived: false,
    alreadyImported: false,
    ...overrides,
  } as ProjectImportThread;
}

const project: ProjectImportProject = {
  key: "folder:/code/synara",
  title: "Synara",
  workspaceRoot: "/code/synara",
  directoryExists: true,
  existingProjectId: ProjectId.makeUnsafe("existing"),
  providers: ["codex", "claudeAgent"],
  lastActiveAt: "2026-09-01T00:00:00.000Z",
  threadCount: 5,
  archivedCount: 1,
  importedCount: 1,
  worktreeCount: 0,
  recommended: true,
  suggestedWorkspaceRoot: null,
  pendingByAccount: [
    { providerInstanceId: ProviderInstanceId.makeUnsafe("codex"), active: 3, archived: 0 },
    { providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"), active: 0, archived: 1 },
  ],
  threads: [
    thread("codex:one", { provider: "codex" }),
    thread("claude:two", { provider: "claudeAgent", archived: true }),
    thread("codex:three", { provider: "codex", alreadyImported: true }),
  ],
};
const later = [
  thread("codex:four", { provider: "codex" }),
  thread("codex:five", { provider: "codex" }),
];
const everyAccount: ProjectImportScope = {
  sources: new Set(["codex", "claudeAgent"]),
  includeArchived: false,
};

describe("project import selection", () => {
  it("preselects recommended projects as a whole and counts conversations not loaded yet", () => {
    const picks = recommendedProjectImportPicks([
      project,
      { ...project, key: "older", recommended: false },
    ]);
    expect([...picks.keys()]).toEqual([project.key]);
    expect(pendingProjectImportCount(project, everyAccount)).toBe(3);
    expect(
      selectedProjectImportCount(project, project.threads, picks.get(project.key), everyAccount),
    ).toBe(3);
    expect(pendingProjectImportCount(project, { ...everyAccount, includeArchived: true })).toBe(4);
    expect(
      pendingProjectImportCount(project, {
        sources: new Set(["claudeAgent"]),
        includeArchived: false,
      }),
    ).toBe(0);
  });

  it("imports every remaining conversation of a whole project, minus unchecked ones", () => {
    let picks = setProjectImportPicked(new Map(), project.key, true);
    picks = setProjectImportThreadPicked(picks, project.key, "codex:four", false);
    const pick = picks.get(project.key)!;
    expect(projectImportPickNeedsAllThreads(project, project.threads, pick, everyAccount)).toBe(
      true,
    );
    expect(
      selectedProjectImportCount(project, [...project.threads, ...later], pick, everyAccount),
    ).toBe(2);

    const items = projectImportPickItems(
      project,
      [...project.threads, ...later, project.threads[0]!],
      pick,
      everyAccount,
    );

    expect(items.map((item) => item.input)).toEqual([
      {
        projectKey: project.key,
        threadKey: "codex:one",
        spaceId: null,
        session: { provider: "codex", providerInstanceId: "codex", externalId: "codex:one" },
      },
      {
        projectKey: project.key,
        threadKey: "codex:five",
        spaceId: null,
        session: { provider: "codex", providerInstanceId: "codex", externalId: "codex:five" },
      },
    ]);
  });

  it("keeps a hand-picked selection to the checked conversations and drops it when empty", () => {
    let picks = setProjectImportThreadPicked(new Map(), project.key, "claude:two", true);
    expect(picks.get(project.key)).toEqual({ all: false, keys: new Set(["claude:two"]) });
    expect(
      projectImportPickItems(project, project.threads, picks.get(project.key), everyAccount),
    ).toEqual([]);
    expect(
      projectImportPickItems(project, project.threads, picks.get(project.key), {
        ...everyAccount,
        includeArchived: true,
      }).map((item) => item.input.threadKey),
    ).toEqual(["claude:two"]);
    picks = setProjectImportThreadPicked(picks, project.key, "claude:two", false);
    expect(picks.has(project.key)).toBe(false);
  });

  it("filters conversations by account and links empty folders once with a moved destination", () => {
    const codexOnly: ProjectImportScope = { sources: new Set(["codex"]), includeArchived: true };
    expect(
      projectImportPickItems(
        project,
        project.threads,
        { all: true, keys: new Set() },
        codexOnly,
      ).map((item) => item.input.threadKey),
    ).toEqual(["codex:one"]);

    const empty: ProjectImportProject = {
      ...project,
      threads: [],
      threadCount: 0,
      archivedCount: 0,
      importedCount: 0,
      pendingByAccount: [],
      existingProjectId: null,
    };
    expect(pendingProjectImportCount(empty, codexOnly)).toBe(1);
    expect(
      projectImportPickItems(empty, [], { all: true, keys: new Set() }, codexOnly, " /code/moved "),
    ).toMatchObject([
      { workspaceRoot: "/code/moved", input: { threadKey: null, workspaceRoot: "/code/moved" } },
    ]);
    expect(
      pendingProjectImportCount(
        { ...empty, existingProjectId: project.existingProjectId },
        codexOnly,
      ),
    ).toBe(0);
  });

  it("lists projects by view, account and search, and resolves conversation IDs to projects", () => {
    const now = Date.parse("2026-09-10T00:00:00.000Z");
    const older: ProjectImportProject = {
      ...project,
      key: "older",
      title: "Older tool",
      workspaceRoot: "/code/older",
      lastActiveAt: "2026-06-01T00:00:00.000Z",
      archivedCount: 0,
      pendingByAccount: [
        {
          providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"),
          active: 1,
          archived: 0,
        },
      ],
      threads: [thread("claude:older", { provider: "claudeAgent" })],
    };
    const options: Parameters<typeof visibleProjectImports>[1] = {
      view: "all",
      sources: new Set(["codex", "claudeAgent"]),
      query: "",
      matchedProjectKeys: null,
      now,
    };
    const titles = (overrides: Partial<Parameters<typeof visibleProjectImports>[1]>) =>
      visibleProjectImports([project, older], { ...options, ...overrides }).map(
        (entry) => entry.title,
      );
    expect(titles({})).toEqual(["Synara", "Older tool"]);
    expect(titles({ view: "recent" })).toEqual(["Synara"]);
    expect(titles({ view: "archived" })).toEqual(["Synara"]);
    expect(titles({ sources: new Set(["codex"]) })).toEqual(["Synara"]);
    expect(titles({ query: "/CODE/older" })).toEqual(["Older tool"]);
    expect(titles({ matchedProjectKeys: new Set(["older"]) })).toEqual(["Older tool"]);
  });

  it("does not conflate provider conversation ids or delimiter-containing project keys", () => {
    expect(projectImportItemKey("a:b", "c")).not.toBe(projectImportItemKey("a", "b:c"));
    expect(projectImportItemKey(project.key, "codex:one")).not.toBe(
      projectImportItemKey(project.key, "claude:one"),
    );
  });
});

describe("continuing imported copies with another account", () => {
  const claude = ProviderInstanceId.makeUnsafe("claudeAgent");
  const work = ProviderInstanceId.makeUnsafe("claude_work");
  const codex = ProviderInstanceId.makeUnsafe("codex");
  function source(
    providerInstanceId: ProviderInstanceId,
    overrides: Partial<ProjectImportSourceSummary> = {},
  ): ProjectImportSourceSummary {
    return {
      provider: providerInstanceId === codex ? "codex" : "claudeAgent",
      providerInstanceId,
      sourceHome: "~/store",
      enabled: true,
      sessionCount: 2,
      projectCount: 1,
      sharedWith: [],
      truncated: false,
      error: null,
      destinations: [{ providerInstanceId }],
      ...overrides,
    };
  }
  const withChoice = source(claude, {
    destinations: [{ providerInstanceId: claude }, { providerInstanceId: work }],
  });

  it("offers a choice only for an enabled store with conversations and a second account", () => {
    expect(hasProjectImportDestinationChoice(withChoice)).toBe(true);
    expect(hasProjectImportDestinationChoice(source(codex))).toBe(false);
    expect(hasProjectImportDestinationChoice({ ...withChoice, sessionCount: 0 })).toBe(false);
    expect(hasProjectImportDestinationChoice({ ...withChoice, enabled: false })).toBe(false);
  });

  it("keeps only choices the latest scan still allows", () => {
    const choices = new Map([
      [claude as string, work],
      [codex as string, work],
      [work as string, work],
    ]);
    expect([...effectiveProjectImportDestinations([withChoice, source(codex)], choices)]).toEqual([
      [claude, work],
    ]);
    expect(effectiveProjectImportDestinations([source(claude)], choices).size).toBe(0);
  });

  it("sends the chosen account only for conversations found in that store", () => {
    const items = projectImportPickItems(
      project,
      [...project.threads, ...later],
      { all: true, keys: new Set() },
      { sources: new Set(["codex", "claudeAgent"]), includeArchived: true },
      undefined,
      new Map([[claude as string, work]]),
    );
    expect(
      items.map((item) => [item.input.threadKey, item.input.destinationProviderInstanceId]),
    ).toEqual([
      ["codex:one", undefined],
      ["claude:two", work],
      ["codex:four", undefined],
      ["codex:five", undefined],
    ]);
  });
});

it("imports a legacy catalog entry by its opaque key without guessing a native ID", () => {
  const legacy = Schema.decodeUnknownSync(ListProjectImportsWireResult)({
    projects: [
      {
        key: project.key,
        title: project.title,
        directoryExists: true,
        workspaceRoot: project.workspaceRoot,
        existingProjectId: null,
        providers: ["codex"],
        threads: [
          {
            key: "opaque-legacy-key",
            provider: "codex",
            title: "Older host chat",
            cwd: project.workspaceRoot,
            createdAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-01T00:00:00.000Z",
            archived: false,
            alreadyImported: false,
          },
          {
            key: "archived-legacy-key",
            provider: "codex",
            title: "Archived chat",
            cwd: project.workspaceRoot,
            createdAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-01T00:00:00.000Z",
            archived: true,
            alreadyImported: false,
          },
        ],
      },
    ],
    sources: [{ provider: "codex", error: null }],
  });
  const catalog = normalizeProjectImportCatalog(legacy);
  const listed = catalog.projects[0]!;
  expect(listed.pendingByAccount).toEqual([
    { providerInstanceId: "codex", active: 1, archived: 1 },
  ]);
  expect(catalog.sources[0]).toMatchObject({ providerInstanceId: "codex", sessionCount: 2 });
  expect(
    projectImportPickNeedsAllThreads(
      listed,
      listed.threads.filter((thread) => !thread.archived),
      { all: true, keys: new Set() },
      everyAccount,
    ),
  ).toBe(false);
  expect(projectImportQueueItem(listed, listed.threads[0]!).input).toEqual({
    projectKey: project.key,
    threadKey: "opaque-legacy-key",
    spaceId: null,
  });
});

it("keeps an exact hit selected after excluding every scanned conversation", () => {
  const scanned = thread("scanned", { provider: "codex" });
  const exact = thread("exact", { provider: "codex" });
  const merged = {
    ...project,
    threadCount: 1,
    pendingByAccount: [{ providerInstanceId: scanned.providerInstanceId, active: 1, archived: 0 }],
  };
  const saved = [scanned, exact];
  const all = { all: true, keys: new Set<string>() };
  expect(selectedProjectImportCount(merged, saved, all, everyAccount, null)).toBe(2);
  expect(
    selectedProjectImportCount(
      merged,
      saved,
      { ...all, keys: new Set([scanned.key]) },
      everyAccount,
      null,
    ),
  ).toBe(1);
});

it("does not subtract an unscanned exact hit from an incomplete catalog selection", () => {
  const exact = thread("exact", { provider: "codex" });
  const scanned = {
    ...project,
    threadCount: 1,
    pendingByAccount: [{ providerInstanceId: exact.providerInstanceId, active: 1, archived: 0 }],
    threads: [],
  };
  const pick = { all: true, keys: new Set([exact.key]) };
  expect(
    selectedProjectImportCount(scanned, [exact], pick, everyAccount, {
      project: scanned,
      threads: [],
    }),
  ).toBe(1);
});

function settle() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function gate() {
  const releases: Array<() => void> = [];
  const started: number[] = [];
  let inFlight = 0;
  let peak = 0;
  const run = (item: number) => {
    started.push(item);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    return new Promise<void>((resolve) => {
      releases.push(() => {
        inFlight -= 1;
        resolve();
      });
    });
  };
  return { releases, started, run, peak: () => peak };
}

describe("forEachProjectImportItem", () => {
  it("starts items in order and never exceeds the limit", async () => {
    const { releases, started, run, peak } = gate();
    const done = forEachProjectImportItem([0, 1, 2, 3, 4, 5, 6], 3, () => false, run);
    await settle();
    expect(started).toEqual([0, 1, 2]);
    while (releases.length > 0) {
      releases.shift()!();
      await settle();
    }
    await done;
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak()).toBe(3);
  });

  it("lets started items finish after a stop without starting more", async () => {
    const { releases, started, run } = gate();
    let stopped = false;
    const done = forEachProjectImportItem([0, 1, 2, 3, 4], 2, () => stopped, run);
    await settle();
    stopped = true;
    for (const release of releases.splice(0)) release();
    await done;
    expect(started).toEqual([0, 1]);
  });

  it("resolves at once for an empty queue", async () => {
    const { started, run } = gate();
    await forEachProjectImportItem([], 4, () => false, run);
    expect(started).toEqual([]);
  });
});
