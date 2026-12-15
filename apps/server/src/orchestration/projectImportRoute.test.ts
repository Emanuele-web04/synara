import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderStartOptions,
  SpaceId,
  ThreadId,
  type ImportProjectInput,
  type ModelSelection,
  type OrchestrationCommand,
  type OrchestrationProject,
  type OrchestrationReadModel,
  ProjectImportProvider,
  type ProviderForkThreadResult,
  type ThreadHandoffImportedMessage,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { resolveThreadWorkspaceCwd } from "@synara/shared/threadEnvironment";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ProjectImportHistoryState,
  ProjectImportOrigin,
  ProjectImportRepository,
} from "../persistence/projectImportRepository";
import { claudeConfigDirForEnvironment } from "../provider/claudeSessionStore";
import { devinStorePathForEnvironment } from "../provider/devinSessionHistory";
import { providerHomeEnvironment } from "../provider/providerProcessEnv";
import type { NativeProjectImportCatalog } from "../provider/projectImportTypes";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ServerSettingsShape } from "../serverSettings";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import type {
  ReadProjectImportHistoryInput,
  ProjectImportHistoryPage,
} from "./projectImportHistory";
import { makeProjectImportHandlers } from "./projectImportRoute";

const CREATED_AT = "2026-09-01T10:00:00.000Z";
const UPDATED_AT = "2026-09-02T10:00:00.000Z";
const temporaryDirectories: string[] = [];
type NativeImportInput = Parameters<NonNullable<ProviderServiceShape["importExternalThread"]>>[0];

async function workspace() {
  const temporary = await mkdtemp(path.join(tmpdir(), "synara-project-import-route-"));
  temporaryDirectories.push(temporary);
  const directory = await realpath(temporary);
  const root = path.join(directory, "workspace");
  await mkdir(root);
  return { directory, root };
}

function existingProject(workspaceRoot: string): OrchestrationProject {
  return {
    id: ProjectId.makeUnsafe("existing-project"),
    kind: "project",
    title: "My existing project",
    workspaceRoot,
    defaultModelSelection: { provider: "codex", model: "saved-model" },
    scripts: [],
    isPinned: true,
    spaceId: SpaceId.makeUnsafe("existing-space"),
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    deletedAt: null,
  };
}

function nativeCatalog(root: string, provider: ProjectImportProvider): NativeProjectImportCatalog {
  return {
    sourceHome: path.join(path.dirname(root), `${provider}-home`),
    projects: [{ id: `native-${provider}`, title: "Native project", roots: [root] }],
    sessions: [
      {
        id: `${provider}-original`,
        title: `${provider} conversation`,
        cwd: root,
        projectId: `native-${provider}`,
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
        archived: false,
      },
    ],
  };
}

function harness(input: {
  root: string;
  projects?: OrchestrationProject[];
  providers?: ProjectImportProvider[];
  useProviderStore?: boolean;
  disabled?: ProjectImportProvider;
  paths?: {
    codexBinaryPath?: string;
    codexHomePath?: string;
    claudeBinaryPath?: string;
  };
  /** Extra provider accounts and the native catalog each one exposes. */
  accounts?: ReadonlyArray<{
    instanceId: string;
    provider: ProjectImportProvider;
    config?: Record<string, unknown>;
    environment?: ReadonlyArray<{ name: string; value: string }>;
    enabled?: boolean;
    catalog: NativeProjectImportCatalog;
  }>;
  sync?: boolean;
  now?: () => number;
}) {
  const providers = input.providers ?? ["codex"];
  const projects = [...(input.projects ?? [])];
  const threads: {
    id: ThreadId;
    projectId: ProjectId;
    deletedAt: string | null;
    modelSelection?: ModelSelection;
  }[] = [];
  const commands: OrchestrationCommand[] = [];
  const appliedCommandIds = new Set<string>();
  const importedMessages = new Map<ThreadId, ReadonlyArray<ThreadHandoffImportedMessage>>();
  const origins = new Map<string, ProjectImportOrigin>();
  const bindings: {
    threadId: ThreadId;
    projectId: ProjectId;
    provider: string;
    providerInstanceId?: string;
    cursor: string | null;
  }[] = [];
  // What ProviderService persists for each native copy: the account it is bound to.
  const providerBindings = new Map<ThreadId, { provider: string; providerInstanceId: string }>();
  const catalogs = new Map(
    providers.map((provider) => [provider, nativeCatalog(input.root, provider)]),
  );
  const complete = vi.fn(
    (sourceKey: string): Effect.Effect<void, unknown> =>
      Effect.sync(() => {
        const origin = origins.get(sourceKey);
        if (!origin) throw new Error("Origin was not reserved");
        origins.set(sourceKey, { ...origin, status: "completed" });
      }),
  );
  const historyStates = new Map<string, ProjectImportHistoryState>();
  const repository = {
    getTranscript: (id: ThreadId) => Effect.sync(() => importedMessages.get(id) ?? []),
    getLegacyMessages: () => Effect.succeed([]),
    getHistory: (id: ThreadId, revision = 0) =>
      Effect.sync(() => historyStates.get(`${id}:${revision}`)),
    saveHistory: (state: ProjectImportHistoryState) =>
      Effect.sync(() => {
        historyStates.set(`${state.threadId}:${state.revision}`, state);
      }),
    isCompleted: (id: ThreadId) =>
      Effect.sync(() =>
        [...origins.values()].some((o) => o.threadId === id && o.status === "completed"),
      ),
    list: () => Effect.sync(() => [...origins.values()]),
    find: (key: string) => Effect.sync(() => origins.get(key)),
    reserve: (
      origin: ProjectImportOrigin,
      replacingThreadId?: ThreadId,
      initial?: ProjectImportHistoryState,
    ) =>
      Effect.sync(() => {
        const current = origins.get(origin.sourceKey);
        if (current && current.threadId !== replacingThreadId) return undefined;
        origins.set(origin.sourceKey, origin);
        if (initial) historyStates.set(origin.threadId + ":0", initial);
        return origin;
      }),
    complete,
    listCopies: () =>
      Effect.sync(() =>
        [...historyStates.values()]
          .filter(
            (state) =>
              state.revision === 0 &&
              !state.sync &&
              (state.provider === "codex" || state.provider === "claudeAgent"),
          )
          .map((state) => ({ provider: state.provider, nativeId: state.nativeId })),
      ),
    listNativeBindings: () => Effect.sync(() => bindings),
    findNativeBinding: (threadId: ThreadId) => Effect.sync(() => providerBindings.get(threadId)),
  } as unknown as ProjectImportRepository;
  const importExternalThread = vi.fn(
    (nativeInput: NativeImportInput): Effect.Effect<ProviderForkThreadResult, unknown> =>
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(ProviderStartOptions)(nativeInput.providerOptions);
        providerBindings.set(nativeInput.threadId, {
          provider: nativeInput.provider,
          providerInstanceId: nativeInput.modelSelection.instanceId ?? nativeInput.provider,
        });
        return {
          threadId: nativeInput.threadId,
          resumeCursor:
            nativeInput.provider === "codex"
              ? { threadId: `${nativeInput.externalThreadId}-copy` }
              : { resume: `${nativeInput.externalThreadId}-copy` },
        };
      }),
  );
  const stopRuntimeSession = vi.fn(
    (_input: { threadId: ThreadId }): Effect.Effect<void, unknown> => Effect.void,
  );
  const readHistory = vi.fn(
    (
      historyInput: ReadProjectImportHistoryInput,
    ): Effect.Effect<ProjectImportHistoryPage, unknown> =>
      Effect.succeed({
        nextCursor: null,
        messages: [
          {
            messageId: MessageId.makeUnsafe(`import:${historyInput.threadId}:first`),
            role: "user",
            text: "Imported fixture message",
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
          },
        ],
      }),
  );
  const engine = {
    getReadModel: () => Effect.succeed({ projects, threads } as unknown as OrchestrationReadModel),
    dispatch: (command: OrchestrationCommand) =>
      Effect.sync(() => {
        commands.push(command);
        if (appliedCommandIds.has(command.commandId)) return { sequence: commands.length };
        appliedCommandIds.add(command.commandId);
        if (command.type === "project.create")
          projects.push({
            ...existingProject(command.workspaceRoot),
            id: command.projectId,
            title: command.title,
            defaultModelSelection: command.defaultModelSelection ?? null,
            isPinned: false,
            spaceId: command.spaceId ?? null,
          });
        if (command.type === "thread.create")
          threads.push({
            id: command.threadId,
            projectId: command.projectId,
            deletedAt: null,
            modelSelection: command.modelSelection,
          });
        if (command.type === "thread.messages.import") {
          importedMessages.set(command.threadId, [
            ...(importedMessages.get(command.threadId) ?? []),
            ...command.messages,
          ]);
        }
        return { sequence: commands.length };
      }),
  } as unknown as OrchestrationEngineShape;
  const accountCatalogs = new Map(
    (input.accounts ?? []).map((account) => [account.instanceId, account.catalog]),
  );
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    syncImportedTranscripts: input.sync ?? false,
    providerInstances: Object.fromEntries(
      (input.accounts ?? []).map((account) => [
        account.instanceId,
        {
          driver: account.provider,
          ...(account.enabled === false ? { enabled: false } : {}),
          ...(account.environment ? { environment: account.environment } : {}),
          config: account.config ?? {},
        },
      ]),
    ),
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      codex: {
        ...DEFAULT_SERVER_SETTINGS.providers.codex,
        enabled: input.disabled !== "codex",
        binaryPath:
          input.paths?.codexBinaryPath ?? DEFAULT_SERVER_SETTINGS.providers.codex.binaryPath,
        homePath: input.paths?.codexHomePath ?? DEFAULT_SERVER_SETTINGS.providers.codex.homePath,
      },
      claudeAgent: {
        ...DEFAULT_SERVER_SETTINGS.providers.claudeAgent,
        enabled: input.disabled !== "claudeAgent",
        binaryPath:
          input.paths?.claudeBinaryPath ?? DEFAULT_SERVER_SETTINGS.providers.claudeAgent.binaryPath,
      },
    },
  };
  const catalogFor = (provider: ProjectImportProvider, instanceId: string) =>
    accountCatalogs.get(instanceId) ?? catalogs.get(provider)!;
  const discover = vi.fn(async (provider: ProjectImportProvider, source: { instanceId: string }) =>
    catalogFor(provider, source.instanceId),
  );
  const lookup = vi.fn(
    async (provider: ProjectImportProvider, source: { instanceId: string }, externalId: string) => {
      const catalog = catalogFor(provider, source.instanceId);
      return {
        ...catalog,
        sessions: catalog.sessions.filter((session) => session.id === externalId),
      };
    },
  );
  const relocateClaudeCopy = vi.fn(
    async (_input: { sessionId: string; fromConfigDir: string; toConfigDir: string }) => ({
      moved: true,
    }),
  );
  let revision = 0;
  const makeHandlers = () =>
    makeProjectImportHandlers({
      repository,
      orchestrationEngine: engine,
      providerService: {
        importExternalThread,
        stopRuntimeSession,
      } as unknown as ProviderServiceShape,
      providerAdapterRegistry: {} as ProviderAdapterRegistryShape,
      serverSettings: {
        getSettings: Effect.succeed(settings),
        getSnapshot: Effect.sync(() => ({ settings, revision })),
      } as unknown as ServerSettingsShape,
      ...(input.useProviderStore ? {} : { discover, lookup, readHistory }),
      relocateClaudeCopy,
      homeDir: path.join(path.dirname(input.root), "server-home"),
      stateDir: path.join(path.dirname(input.root), "server-state"),
      ...(input.now ? { now: input.now } : {}),
    });
  const handlers = makeHandlers();
  const preview = () => Effect.runPromise(handlers.listProjectImports({ providers }));
  const request = async (
    provider: ProjectImportProvider = providers[0]!,
  ): Promise<ImportProjectInput> => {
    const catalog = await preview();
    const project = catalog.projects.find((entry) =>
      entry.threads.some((thread) => thread.provider === provider),
    );
    if (!project) throw new Error("Missing fixture project");
    return {
      projectKey: project.key,
      threadKey: project.threads.find((entry) => entry.provider === provider)!.key,
    };
  };
  return {
    ...handlers,
    /** A new server process: same durable state, empty catalog cache. */
    restart: makeHandlers,
    updateAccountSettings: () => {
      revision++;
    },
    discover,
    lookup,
    preview,
    request,
    projects,
    threads,
    commands,
    origins,
    bindings,
    providerBindings,
    relocateClaudeCopy,
    importedMessages,
    importExternalThread,
    stopRuntimeSession,
    readHistory,
    complete,
    catalogs,
  };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("project import routes", () => {
  it("scopes a native binding to the right store and respects explicit resume commands", async () => {
    const { root, directory } = await workspace();
    const id = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";
    const project = existingProject(root);
    const catalog = (provider: "codex" | "claudeAgent", sourceHome: string) => {
      const base = nativeCatalog(root, provider);
      return { ...base, sourceHome, sessions: [{ ...base.sessions[0]!, id }] };
    };
    const test = harness({
      root,
      projects: [project],
      providers: ["codex", "claudeAgent"],
      accounts: [
        {
          instanceId: "codex_work",
          provider: "codex",
          config: { homePath: path.join(directory, "work") },
          catalog: catalog("codex", path.join(directory, "work")),
        },
      ],
    });
    test.catalogs.set("codex", catalog("codex", path.join(directory, "personal")));
    test.catalogs.set("claudeAgent", catalog("claudeAgent", path.join(directory, "claude")));
    const threadId = ThreadId.makeUnsafe("existing-thread");
    test.threads.push({ id: threadId, projectId: project.id, deletedAt: null });
    test.bindings.push({
      threadId,
      projectId: project.id,
      provider: "codex",
      providerInstanceId: "codex_work",
      cursor: JSON.stringify({ threadId: id }),
    });
    const found = await Effect.runPromise(
      test.findProjectImportSessions({ query: "codex resume " + id }),
    );
    expect(
      found.hits.map((hit) => [hit.thread.providerInstanceId, hit.thread.alreadyImported]),
    ).toEqual([
      ["codex", false],
      ["codex_work", true],
    ]);
    const personal = found.hits[0]!;
    expect(
      (
        await Effect.runPromise(
          test.importProject({ projectKey: personal.project.key, threadKey: personal.thread.key }),
        )
      ).status,
    ).toBe("imported");
  });

  it("finds an OpenCode ID with no title match, without scanning unrelated accounts", async () => {
    const { root } = await workspace();
    const id = "ses_d89144064ffecV1H8GPVSCJpQF";
    const test = harness({ root, providers: ["opencode", "codex"] });
    const catalog = nativeCatalog(root, "opencode");
    test.catalogs.set("opencode", { ...catalog, sessions: [{ ...catalog.sessions[0]!, id }] });
    const found = await Effect.runPromise(test.findProjectImportSessions({ query: id }));
    expect(found.hits.map((h) => h.thread.externalId)).toEqual([id]);
    expect(test.discover).not.toHaveBeenCalled();
    expect(test.lookup.mock.calls.map(([driver]) => driver).sort()).toEqual(["codex", "opencode"]);
  });

  it("recognizes OpenCode sessions resumed with a string cursor", async () => {
    const { root } = await workspace();
    const project = existingProject(root);
    const test = harness({ root, providers: ["opencode"], projects: [project] });
    const threadId = ThreadId.makeUnsafe("current");
    test.threads.push({ id: threadId, projectId: project.id, deletedAt: null });
    test.bindings.push({
      threadId,
      projectId: project.id,
      provider: "opencode",
      providerInstanceId: "opencode",
      cursor: JSON.stringify("opencode-original"),
    });
    const request = await test.request();
    expect(await Effect.runPromise(test.importProject(request))).toMatchObject({
      status: "already-present",
      threadId,
    });
    expect(test.commands).toEqual([]);
  });

  it("rejects an empty transcript before creating a destination", async () => {
    const { root } = await workspace();
    const test = harness({ root, providers: ["devin"] });
    test.readHistory.mockReturnValueOnce(Effect.succeed({ messages: [], nextCursor: null }));
    await expect(Effect.runPromise(test.importProject(await test.request()))).rejects.toThrow(
      /No visible messages/,
    );
    expect(test.commands).toHaveLength(0);
    expect(test.origins.size).toBe(0);
  });

  it.each(["pi", "omp"] as const)(
    "reads a forked %s session from a flat directory using its active leaf",
    async (provider) => {
      const { root, directory } = await workspace();
      const home = path.join(directory, "server-home");
      for (const key of ["PI_CODING_AGENT_SESSION_DIR", "PI_CONFIG_DIR", "PI_CODING_AGENT_DIR"])
        vi.stubEnv(key, undefined);
      const folder = path.join(home, "." + provider, "agent/sessions");
      await mkdir(folder, { recursive: true });
      const id = "branch_one";
      const filename = "2026-09-01T10-00-00-000Z_" + id + ".jsonl";
      const entries = [
        {
          type: "session",
          version: 3,
          id,
          cwd: root,
          parentSession: "parent.jsonl",
          forkTrigger: "fork",
        },
        { type: "model_change", id: "model", parentId: null, provider: "demo", modelId: "small" },
        {
          type: "message",
          id: "q",
          parentId: "model",
          message: { role: "user", content: "question" },
          timestamp: CREATED_AT,
        },
        {
          type: "message",
          id: "a",
          parentId: "q",
          message: { role: "assistant", content: "answer" },
          timestamp: UPDATED_AT,
        },
        ...(provider === "omp"
          ? [
              {
                type: "message",
                id: "late",
                parentId: "q",
                activeLeafId: "a",
                message: { role: "assistant", content: "off branch" },
                timestamp: UPDATED_AT,
              },
            ]
          : []),
      ];
      await writeFile(
        path.join(folder, filename),
        entries.map((e) => JSON.stringify(e)).join("\n"),
      );
      const test = harness({
        root,
        providers: [provider],
        useProviderStore: true,
        paths: { codexHomePath: path.join(home, ".codex") },
      });
      const found = await Effect.runPromise(
        test.findProjectImportSessions({ query: path.join(folder, filename) }),
      );
      expect(found.hits.map((h) => h.thread.externalId)).toEqual([id]);
      const result = await Effect.runPromise(test.importProject(await test.request()));
      expect(test.importedMessages.get(result.threadId!)?.map((m) => m.text)).toEqual([
        "question",
        "answer",
      ]);
    },
  );

  it("scans each account and copies a work-account conversation into that account", async () => {
    const { root } = await workspace();
    const workCatalog = {
      ...nativeCatalog(root, "codex"),
      sourceHome: path.join(path.dirname(root), "codex-work-home"),
      sessions: [{ ...nativeCatalog(root, "codex").sessions[0]!, id: "codex-work-original" }],
    };
    const test = harness({
      root,
      accounts: [
        {
          instanceId: "codex_work",
          provider: "codex",
          config: { homePath: "/accounts/codex-work" },
          catalog: workCatalog,
        },
      ],
    });

    const preview = await test.preview();
    const threads = preview.projects.flatMap((project) => project.threads);
    expect(threads.map((thread) => [thread.providerInstanceId, thread.title])).toEqual(
      expect.arrayContaining([
        ["codex", "codex conversation"],
        ["codex_work", "codex conversation"],
      ]),
    );
    const sourceSummary = {
      provider: "codex",
      sourceHome: expect.any(String),
      enabled: true,
      sessionCount: 1,
      projectCount: 1,
      sharedWith: [],
      truncated: false,
      error: null,
    };
    // Different Codex homes: a copy cannot continue with the other account.
    expect(preview.sources).toEqual([
      {
        ...sourceSummary,
        providerInstanceId: "codex",
        destinations: [{ providerInstanceId: "codex" }],
      },
      {
        ...sourceSummary,
        providerInstanceId: "codex_work",
        accountLabel: expect.any(String),
        destinations: [{ providerInstanceId: "codex_work", accountLabel: expect.any(String) }],
      },
    ]);
    expect(threads.find((thread) => thread.providerInstanceId === "codex")?.accountLabel).toBe(
      undefined,
    );
    expect(
      threads.find((thread) => thread.providerInstanceId === "codex_work")?.accountLabel,
    ).toEqual(expect.any(String));

    const project = preview.projects[0]!;
    const workThread = project.threads.find(
      (thread) => thread.providerInstanceId === "codex_work",
    )!;
    const result = await Effect.runPromise(
      test.importProject({ projectKey: project.key, threadKey: workThread.key }),
    );

    expect(result.status).toBe("imported");
    const copy = test.importExternalThread.mock.calls[0]![0];
    expect(copy.externalThreadId).toBe("codex-work-original");
    expect(copy.modelSelection).toMatchObject({ provider: "codex", instanceId: "codex_work" });
    expect(copy.providerOptions?.codex).toMatchObject({
      homePath: "/accounts/codex-work",
      accountId: "codex_work",
    });
    expect(test.readHistory.mock.calls[0]![0].providerInstanceId).toBe("codex_work");
    const sessionSet = test.commands.find((command) => command.type === "thread.session.set");
    expect(sessionSet?.type === "thread.session.set" && sessionSet.session.providerInstanceId).toBe(
      "codex_work",
    );
  });

  it.each(["cursor", "antigravity", "grok", "droid", "pi", "omp", "opencode", "codex"] as const)(
    "discovers %s directly and follows the selected account across restart",
    async (provider) => {
      const { directory, root } = await workspace();
      const home = path.join(directory, "server-home");
      const id = "88b52435-effe-4721-bae4-c8a9af561d05";
      const files = {
        cursor: ".cursor/projects/project/agent-transcripts/" + id + "/" + id + ".jsonl",
        antigravity:
          ".gemini/antigravity-cli/brain/" + id + "/.system_generated/logs/transcript.jsonl",
        grok: ".grok/sessions/project/" + id + "/updates.jsonl",
        droid: ".factory/sessions/project/" + id + ".jsonl",
        pi: ".pi/agent/sessions/--project--/2026-09-01T10-00-00-000Z_" + id + ".jsonl",
        omp: ".omp/agent/sessions/--project--/2026-09-01T10-00-00-000Z_" + id + ".jsonl",
        opencode: ".local/share/opencode/opencode.db",
        codex: ".codex/sessions/2026/09/01/rollout-2026-09-01T10-00-00-" + id + ".jsonl",
      };
      const file = path.join(home, files[provider]);
      await mkdir(path.dirname(file), { recursive: true });
      for (const key of [
        "OPENCODE_DB",
        "XDG_DATA_HOME",
        "GROK_HOME",
        "CURSOR_DATA_DIR",
        "CURSOR_CONFIG_DIR",
        "PI_CODING_AGENT_DIR",
        "PI_CODING_AGENT_SESSION_DIR",
        "PI_CONFIG_DIR",
        "CODEX_SQLITE_HOME",
      ])
        vi.stubEnv(key, undefined);
      if (provider === "grok")
        await writeFile(
          path.join(path.dirname(file), "summary.json"),
          JSON.stringify({ info: { cwd: root } }),
        );
      if (provider === "codex") {
        const db = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
        try {
          db.exec(
            "CREATE TABLE threads(id TEXT,cwd TEXT,source TEXT,created_at INTEGER,updated_at INTEGER,rollout_path TEXT)",
          );
          db.prepare("INSERT INTO threads VALUES (?,?,'cli',1,2,?)").run(id, root, file);
        } finally {
          db.close();
        }
      }
      const write = async (extend: boolean) => {
        const messages = ["question", "answer", ...(extend ? ["follow up"] : [])].map(
          (text, index) => ({
            role: index === 1 ? "assistant" : "user",
            text,
            timestamp: new Date(Date.parse(CREATED_AT) + index * 1000).toISOString(),
          }),
        );
        if (provider === "opencode") {
          const db = new DatabaseSync(file);
          try {
            db.exec(`CREATE TABLE IF NOT EXISTS session (id TEXT, directory TEXT, title TEXT, parent_id TEXT,revert TEXT,time_archived INTEGER,time_created INTEGER,time_updated INTEGER);
            CREATE TABLE IF NOT EXISTS session_message (session_id TEXT,type TEXT,data TEXT,time_created INTEGER,seq INTEGER);
            DELETE FROM session; DELETE FROM session_message;`);
            db.prepare("INSERT INTO session VALUES (?,?,'OpenCode',NULL,NULL,NULL,1,2)").run(
              id,
              root,
            );
            for (const [index, m] of messages.entries()) {
              db.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)").run(
                id,
                m.role,
                JSON.stringify({
                  text: m.text,
                  content: [
                    { type: "reasoning", text: "secret" },
                    { type: "text", text: m.text },
                  ],
                }),
                Date.parse(m.timestamp),
                index,
              );
            }
          } finally {
            db.close();
          }
          return;
        }
        const rows: unknown[] = [];
        if (provider === "codex") rows.push({ type: "session_meta", payload: { id, cwd: root } });
        if (provider === "droid") rows.push({ type: "session_start", id, cwd: root });
        if (provider === "pi" || provider === "omp")
          rows.push(
            { type: "session", id, cwd: root, version: 3 },
            {
              type: "model_change",
              id: "model",
              parentId: null,
              ...(provider === "pi"
                ? { provider: "test", modelId: "small" }
                : { model: "test/small" }),
            },
          );
        for (const [index, { role, text, timestamp }] of messages.entries()) {
          const user = role === "user";
          const message = {
            role,
            content: [
              { type: "thinking", text: "secret" },
              { type: "text", text },
            ],
          };
          switch (provider) {
            case "cursor":
              rows.push({ role, message, timestamp, cwd: root });
              break;
            case "grok":
              rows.push({
                method: "session/update",
                timestamp,
                params: {
                  sessionId: id,
                  update: {
                    sessionUpdate: user ? "user_message_chunk" : "agent_message_chunk",
                    content: { type: "text", text },
                  },
                },
              });
              break;
            case "antigravity":
              rows.push({
                status: "DONE",
                source: user ? "USER_EXPLICIT" : "MODEL",
                type: user ? "USER_INPUT" : "PLANNER_RESPONSE",
                created_at: timestamp,
                thinking: "secret",
                content: user
                  ? "<USER_REQUEST>" +
                    text +
                    "</USER_REQUEST><ADDITIONAL_METADATA>secret</ADDITIONAL_METADATA>"
                  : text,
                workspacePaths: [root],
              });
              break;
            case "codex":
              rows.push({
                type: "event_msg",
                timestamp,
                payload: { type: user ? "user_message" : "agent_message", message: text },
              });
              break;
            default:
              rows.push({
                type: "message",
                id: String(index),
                parentId: index ? String(index - 1) : "model",
                message,
                timestamp,
              });
          }
        }
        await writeFile(file, rows.map((r) => JSON.stringify(r)).join("\n"));
      };
      await write(false);
      const test = harness({
        root,
        providers: [provider],
        useProviderStore: true,
        sync: true,
        paths: { codexHomePath: path.join(home, ".codex") },
      });
      const catalog = await test.preview();
      expect(catalog.sources[0]?.error).toBeNull();
      expect(catalog.projects[0]?.workspaceRoot).toBe(root);
      const request = { ...(await test.request(provider)), sync: true };
      const result = await Effect.runPromise(test.importProject(request));
      const texts = () => test.importedMessages.get(result.threadId!)?.map((m) => m.text);
      expect(texts()).toEqual(["question", "answer"]);
      expect(test.threads[0]?.modelSelection?.provider).toBe(provider);
      expect(test.importExternalThread).not.toHaveBeenCalled();
      await write(true);
      await Effect.runPromise(test.restart().syncTranscripts());
      await Effect.runPromise(test.syncTranscripts());
      expect(texts()).toEqual(["question", "answer", "follow up"]);
      expect((await test.preview()).projects[0]?.importedCount).toBe(1);
      expect(test.projects).toHaveLength(1);
    },
  );

  it.each(["message", "session_message"])(
    "keeps OpenCode user summaries and waits for settled replies in %s",
    async (layout) => {
      const { directory, root } = await workspace();
      const file = path.join(directory, "server-home/.local/share/opencode/opencode.db");
      vi.stubEnv("OPENCODE_DB", undefined);
      vi.stubEnv("XDG_DATA_HOME", undefined);
      await mkdir(path.dirname(file), { recursive: true });
      const db = new DatabaseSync(file);
      try {
        db.exec(`CREATE TABLE session (id TEXT,directory TEXT,title TEXT,parent_id TEXT,revert TEXT,time_archived INTEGER,time_created INTEGER,time_updated INTEGER);
        CREATE TABLE message (session_id TEXT,id TEXT,data TEXT,time_created INTEGER);
        CREATE TABLE part (session_id TEXT,message_id TEXT,id TEXT,data TEXT);
        CREATE TABLE session_message (session_id TEXT,type TEXT,data TEXT,time_created INTEGER,seq INTEGER);`);
        db.prepare("INSERT INTO session VALUES ('ses_test',?,'Test',NULL,NULL,NULL,1,2)").run(root);
        const write = (complete: boolean) => {
          db.exec("DELETE FROM message; DELETE FROM part; DELETE FROM session_message");
          for (const [index, role, text, extras] of [
            [1, "user", "original", { summary: { diffs: [] } }],
            [2, "assistant", "hidden", { summary: true, finish: "stop" }],
            [
              3,
              "assistant",
              complete ? "finished reply" : "partial",
              complete ? { finish: "stop" } : {},
            ],
          ] as const) {
            const part = { type: "text", text };
            const info = { role, time: { created: index }, ...extras };
            if (layout === "message") {
              db.prepare("INSERT INTO message VALUES ('ses_test',?,?,?)").run(
                index,
                JSON.stringify(info),
                index,
              );
              db.prepare("INSERT INTO part VALUES ('ses_test',?,'p',?)").run(
                index,
                JSON.stringify(part),
              );
            } else {
              db.prepare("INSERT INTO session_message VALUES ('ses_test',?,?,?,?)").run(
                role,
                JSON.stringify({ ...info, text, content: [part] }),
                index,
                index,
              );
            }
          }
        };
        write(false);
        const test = harness({ root, providers: ["opencode"], useProviderStore: true, sync: true });
        const result = await Effect.runPromise(
          test.importProject({ ...(await test.request()), sync: true }),
        );
        const contents = () =>
          test.importedMessages.get(result.threadId!)?.map((message) => message.text);
        expect(contents()).toEqual(["original"]);
        write(true);
        await Effect.runPromise(test.restart().syncTranscripts());
        expect(contents()).toEqual(["original", "finished reply"]);
      } finally {
        db.close();
      }
    },
  );

  it("preserves undated messages across atomic replacements and refuses a changed project", async () => {
    const { root, directory } = await workspace();
    vi.stubEnv("CURSOR_CONFIG_DIR", undefined);
    vi.stubEnv("CURSOR_DATA_DIR", undefined);
    const folder = path.join(directory, "server-home/.cursor/projects/project/agent-transcripts");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, "chat.jsonl");
    const write = async (cwd: string, ...texts: string[]) => {
      await writeFile(
        file + ".tmp",
        texts
          .map((text) => JSON.stringify({ role: "user", cwd, message: { content: text } }))
          .join("\n"),
      );
      await rename(file + ".tmp", file);
    };
    await write(root, "start");
    const test = harness({ root, providers: ["cursor"], sync: true, useProviderStore: true });
    const result = await Effect.runPromise(
      test.importProject({ ...(await test.request()), sync: true }),
    );
    const texts = () => test.importedMessages.get(result.threadId!)?.map((m) => m.text);
    await write(root, "start", "second");
    await Effect.runPromise(test.restart().syncTranscripts());
    expect(texts()).toEqual(["start", "second"]);
    await write("", "start", "second", "lost the original workspace");
    await Effect.runPromise(test.restart().syncTranscripts());
    expect(texts()).toEqual(["start", "second"]);
    await write(directory, "start", "second", "another project");
    await Effect.runPromise(test.restart().syncTranscripts());
    expect(texts()).toEqual(["start", "second"]);
  });

  it.skipIf(process.platform === "win32")(
    "skips a broken existing project when importing a healthy one",
    async () => {
      const { root, directory } = await workspace();
      const loop = path.join(directory, "cycle");
      await symlink(loop, loop);
      const test = harness({ root, projects: [existingProject(loop)] });
      const result = await Effect.runPromise(test.importProject(await test.request()));
      expect(result.status).toBe("imported");
      expect(test.projects.find((project) => project.id === result.projectId)?.workspaceRoot).toBe(
        root,
      );
    },
  );

  it("maps a linked project folder to its real directory for transcript import", async () => {
    const { root, directory } = await workspace();
    const link = path.join(directory, "workspace-alias");
    await symlink(root, link, process.platform === "win32" ? "junction" : "dir");
    const folder = path.join(directory, "server-home/.factory/sessions/project");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, "linked.jsonl");
    await writeFile(
      file,
      [
        { type: "session_start", id: "linked", cwd: link },
        { type: "message", message: { role: "user", content: "hello" } },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    const test = harness({ root, providers: ["droid"], useProviderStore: true });
    const result = await Effect.runPromise(test.importProject(await test.request()));
    expect(result.status).toBe("imported");
    expect(test.projects[0]?.workspaceRoot).toBe(root);
  });

  it.each([false, true])(
    "keeps pathless Cursor history in a dedicated workspace with sync=%s",
    async (sync) => {
      const { root, directory } = await workspace();
      const home = path.join(directory, "server-home");
      vi.stubEnv("CURSOR_CONFIG_DIR", undefined);
      vi.stubEnv("CURSOR_DATA_DIR", undefined);
      const folder = path.join(home, ".cursor/projects/ambiguous-slug/agent-transcripts");
      await mkdir(folder, { recursive: true });
      const file = path.join(folder, "pathless.jsonl");
      const write = (texts: string[]) =>
        writeFile(
          file,
          texts
            .map((text) =>
              JSON.stringify({
                role: "user",
                message: { content: [{ type: "text", text }] },
                timestamp: CREATED_AT,
              }),
            )
            .join("\n"),
        );
      await write(["first"]);
      const test = harness({
        root,
        projects: [existingProject(directory)],
        providers: ["cursor"],
        sync: true,
        useProviderStore: true,
      });
      const project = (await test.preview()).projects[0]!;
      expect(project.emptyWorkspace).toBe(true);
      expect(project.workspaceRoot).toBe(
        path.join(directory, "server-state/import-workspaces/cursor/Cursor chats"),
      );
      const request = await test.request();
      const result = await Effect.runPromise(test.importProject({ ...request, sync }));
      expect(await readdir(project.workspaceRoot)).toEqual([]);
      await write(["first", "later"]);
      await Effect.runPromise(test.restart().syncTranscripts());
      expect(test.importedMessages.get(result.threadId!)?.map((m) => m.text)).toEqual(
        sync ? ["first", "later"] : ["first"],
      );
    },
  );

  it("does not leave a project or chat when the selected local transcript becomes unreadable", async () => {
    const { root, directory } = await workspace();
    const folder = path.join(directory, "server-home/.factory/sessions/project");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, "session.jsonl");
    await writeFile(
      file,
      [
        { type: "session_start", id: "session", cwd: root },
        { type: "message", timestamp: CREATED_AT, message: { role: "user", content: "question" } },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    const test = harness({ root, providers: ["droid"], useProviderStore: true });
    const request = await test.request();
    await writeFile(file, "{");
    await expect(
      Effect.runPromise(test.importProject({ ...request, sync: true })),
    ).rejects.toBeDefined();
    expect(test.projects).toHaveLength(0);
    expect(test.threads).toHaveLength(0);
  });

  it("syncs the visible Claude SDK chain without forking or writing to the source", async () => {
    const { root, directory } = await workspace();
    const home = path.join(directory, "claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", home);
    const id = "17fc3627-eccb-4f91-8263-866024c63c21";
    const folder = path.join(home, "projects", root.replace(/[^a-zA-Z0-9]/gu, "-"));
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, id + ".jsonl");
    const rows = ["question", "answer", "follow up", "second reply"].map((text, index) => {
      const role = index % 2 ? "assistant" : "user";
      return {
        type: role,
        uuid: "11111111-1111-4111-8111-11111111111" + index,
        parentUuid: index ? "11111111-1111-4111-8111-11111111111" + (index - 1) : null,
        isSidechain: false,
        sessionId: id,
        cwd: root,
        timestamp: new Date(Date.parse(CREATED_AT) + index * 1000).toISOString(),
        message: {
          role,
          content: [{ type: "text", text }],
          ...(role === "assistant" ? { id: "msg_" + index, stop_reason: "end_turn" } : {}),
        },
      };
    });
    const write = (length: number) =>
      writeFile(
        file,
        rows
          .slice(0, length)
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    await write(2);
    const test = harness({ root, providers: ["claudeAgent"], sync: true, useProviderStore: true });
    const request = await test.request();
    const result = await Effect.runPromise(test.importProject({ ...request, sync: true }));
    const texts = () => test.importedMessages.get(result.threadId!)?.map((m) => m.text);
    expect(texts()).toEqual(["question", "answer"]);
    expect(test.importExternalThread).not.toHaveBeenCalled();
    await write(4);
    await Effect.runPromise(test.restart().syncTranscripts());
    expect(texts()).toEqual(["question", "answer", "follow up", "second reply"]);
    expect(await readdir(folder)).toEqual([id + ".jsonl"]);
  });

  const piMessage = (id: string, parentId: string, role: string, content: unknown) => ({
    type: "message",
    id,
    parentId,
    message: { role, content },
  });

  it.each(["pi", "opencode", "opencode-legacy"] as const)(
    "imports only visible text and follows the same %s export",
    async (format) => {
      const { root } = await workspace();
      const provider = format === "pi" ? "pi" : "opencode";
      const dir = path.join(
        path.dirname(root),
        "server-state",
        "project-import",
        provider,
        provider,
      );
      await mkdir(dir, { recursive: true });
      const time = { created: Date.parse(CREATED_AT) };
      const answer = [
        { type: "reasoning", text: "private" },
        { type: "text", text: "reply" },
        { type: "tool", text: "private" },
      ];
      const write = (id: string, extend = false) => {
        const extra = extend ? ["more"] : [];
        if (format === "pi") {
          const entries = [
            { type: "session", version: 3, id, cwd: root },
            { type: "model_change", id: "a", parentId: null, provider: "test", modelId: "model" },
            piMessage("b", "a", "user", "hello"),
            piMessage("c", "b", "assistant", "abandoned branch"),
            piMessage("d", "b", "assistant", answer),
            ...extra.map((text) => piMessage("e", "d", "user", text)),
          ];
          return writeFile(
            path.join(dir, "sample.jsonl"),
            entries.map((e) => JSON.stringify({ ...e, timestamp: CREATED_AT })).join("\n"),
          );
        }
        const data =
          format === "opencode"
            ? {
                info: { id, location: { directory: root } },
                messages: [
                  { type: "user", text: "hello", time },
                  { type: "synthetic", text: "private", time },
                  { type: "assistant", content: answer, time },
                  ...extra.map((text) => ({ type: "user", text, time })),
                ],
              }
            : {
                info: { id, directory: root },
                messages: [
                  {
                    info: { role: "user", time },
                    parts: [
                      { type: "text", synthetic: true, text: "private" },
                      { type: "text", text: "hello" },
                    ],
                  },
                  { info: { role: "assistant", time }, parts: answer },
                  ...extra.map((text) => ({
                    info: { role: "user", time },
                    parts: [{ type: "text", text }],
                  })),
                ],
              };
        return writeFile(path.join(dir, "sample.json"), JSON.stringify(data));
      };
      await write("original");
      await writeFile(path.join(dir, "broken.json"), "do not expose this");
      const test = harness({
        root,
        providers: [provider],
        useProviderStore: true,
        sync: true,
        accounts: [{ instanceId: provider, provider, catalog: nativeCatalog(root, provider) }],
      });
      const result = await Effect.runPromise(
        test.importProject({ ...(await test.request(provider)), sync: true }),
      );
      expect((await test.preview()).sources.find((s) => s.provider === provider)?.error).toBe(
        "Could not import broken.json.",
      );
      if (provider === "pi") expect(test.threads[0]?.modelSelection?.model).toBe("test/model");
      const contents = () => test.importedMessages.get(result.threadId!)?.map((m) => m.text);
      expect(contents()).toEqual(["hello", "reply"]);
      await write("replaced", true);
      await Effect.runPromise(test.syncTranscripts());
      expect(contents()).toEqual(["hello", "reply"]);
      await write("original", true);
      await Effect.runPromise(test.restart().syncTranscripts());
      expect(contents()).toEqual(["hello", "reply", "more"]);
    },
  );

  it.each(["opencode", "cursor", "antigravity", "grok", "droid", "pi", "omp"] as const)(
    "imports and follows %s transcript files without touching the runtime",
    async (provider) => {
      const { root } = await workspace();
      const dir = path.join(
        path.dirname(root),
        "server-state",
        "project-import",
        provider,
        provider,
      );
      await mkdir(dir, { recursive: true });
      const write = (...texts: string[]) =>
        writeFile(
          path.join(dir, "sample.json"),
          JSON.stringify({
            title: "Imported conversation",
            cwd: root,
            model: "test-model",
            messages: texts.map((text, index) => ({
              role: index % 2 ? "assistant" : "user",
              text,
              createdAt: CREATED_AT,
            })),
          }),
        );
      await write("one");
      const test = harness({
        root,
        providers: [provider],
        useProviderStore: true,
        sync: true,
        accounts: [{ instanceId: provider, provider, catalog: nativeCatalog(root, provider) }],
      });
      const request = await test.request(provider);
      const result = await Effect.runPromise(test.importProject({ ...request, sync: true }));
      expect(result.status).toBe("imported");
      expect(test.importExternalThread).not.toHaveBeenCalled();
      expect(test.threads[0]?.modelSelection?.provider).toBe(provider);
      const contents = () => test.importedMessages.get(result.threadId!)?.map((m) => m.text);
      expect(contents()).toEqual(["one"]);
      await write("one", "two");
      await Effect.runPromise(test.restart().syncTranscripts());
      await Effect.runPromise(test.syncTranscripts());
      expect(contents()).toEqual(["one", "two"]);
      await write("changed", "two", "three");
      await Effect.runPromise(test.syncTranscripts());
      expect(contents()).toEqual(["one", "two"]);
      const [first, second] = test.importedMessages.get(result.threadId!)!;
      test.importedMessages.set(result.threadId!, [first!, { ...second!, text: "edited locally" }]);
      await write("one", "two", "three");
      await Effect.runPromise(test.syncTranscripts());
      expect(contents()).toEqual(["one", "edited locally"]);
    },
  );

  it("discards an in-flight sync read after account settings change", async () => {
    const { root, directory } = await workspace();
    const profileDir = path.join(directory, "devin-profile");
    const sourceHome = devinStorePathForEnvironment(
      providerHomeEnvironment(profileDir, process.platform),
    );
    const test = harness({
      root,
      sync: true,
      providers: ["devin"],
      accounts: [
        {
          instanceId: "devin",
          provider: "devin",
          config: { profileDir },
          catalog: { ...nativeCatalog(root, "devin"), sourceHome },
        },
      ],
    });
    const result = await Effect.runPromise(
      test.importProject({ ...(await test.request()), sync: true }),
    );
    const first = test.importedMessages.get(result.threadId!)![0]!;
    const page = {
      nextCursor: null,
      messages: [first, { ...first, messageId: MessageId.makeUnsafe("next"), text: "next" }],
    };
    test.readHistory
      .mockImplementationOnce(() =>
        Effect.sync(() => {
          test.updateAccountSettings();
          return page;
        }),
      )
      .mockReturnValue(Effect.succeed(page));
    await Effect.runPromise(test.syncTranscripts());
    expect(test.readHistory).toHaveBeenCalledTimes(2);
    expect(test.importedMessages.get(result.threadId!)).toEqual([first]);
    await Effect.runPromise(test.syncTranscripts());
    expect(test.importedMessages.get(result.threadId!)).toEqual(page.messages);
    test.projects[0] = { ...test.projects[0]!, deletedAt: UPDATED_AT };
    test.readHistory.mockClear();
    await Effect.runPromise(test.syncTranscripts());
    expect(test.readHistory).not.toHaveBeenCalled();
  });

  it("imports a history-only provider's conversation without starting a provider process", async () => {
    const { root } = await workspace();
    const test = harness({
      root,
      providers: ["devin"],
      accounts: [{ instanceId: "devin", provider: "devin", catalog: nativeCatalog(root, "devin") }],
    });

    const result = await Effect.runPromise(test.importProject(await test.request("devin")));

    expect(result.status).toBe("imported");
    // No fork call: the copy is the store's own conversation, not a new session.
    expect(test.importExternalThread).not.toHaveBeenCalled();
    expect(test.stopRuntimeSession).not.toHaveBeenCalled();
    expect(test.readHistory.mock.calls[0]?.[0]).toMatchObject({
      provider: "devin",
      nativeId: "devin-original",
    });
    expect(test.importedMessages.get(result.threadId!)).toHaveLength(1);
    const created = test.commands.find((command) => command.type === "thread.create");
    expect(created?.type === "thread.create" && created.modelSelection).toMatchObject({
      provider: "devin",
      model: "adaptive",
    });
  });

  it("discovers and imports a Devin session from an isolated SQLite store", async () => {
    const { directory, root } = await workspace();
    const profile = path.join(directory, "devin-profile");
    const ambient = path.join(directory, "ambient-data");
    vi.stubEnv("XDG_DATA_HOME", ambient);
    vi.stubEnv("LOCALAPPDATA", ambient);
    const storePath = devinStorePathForEnvironment(
      providerHomeEnvironment(profile, process.platform),
    );
    await mkdir(path.dirname(storePath), { recursive: true });
    const store = new DatabaseSync(storePath);
    const sessionId = "11111111-1111-4111-8111-111111111111";
    try {
      store.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY, working_directory TEXT, created_at INTEGER,
          last_activity_at INTEGER, title TEXT, main_chain_id INTEGER, hidden INTEGER
        );
        CREATE TABLE message_nodes (
          session_id TEXT, node_id INTEGER, parent_node_id INTEGER,
          chat_message TEXT, created_at INTEGER
        );
      `);
      store
        .prepare("INSERT INTO sessions VALUES (?, ?, 1, 2, 'Fixture', 1, 0)")
        .run(sessionId, root);
      store.prepare("INSERT INTO message_nodes VALUES (?, 1, NULL, ?, 1)").run(
        sessionId,
        JSON.stringify({
          role: "user",
          content: "Synthetic Devin input",
          metadata: { is_user_input: true },
        }),
      );
    } finally {
      store.close();
    }
    const test = harness({
      root,
      providers: ["devin"],
      sync: true,
      useProviderStore: true,
      paths: { codexHomePath: path.join(directory, "empty-codex-store") },
      accounts: [
        {
          instanceId: "devin_work",
          provider: "devin",
          config: { profileDir: profile },
          catalog: nativeCatalog(root, "devin"),
        },
        {
          instanceId: "devin_unconfigured",
          provider: "devin",
          catalog: nativeCatalog(root, "devin"),
        },
      ],
    });
    const preview = await test.preview();
    const project = preview.projects[0]!;
    const thread = project.threads[0]!;
    expect(thread).toMatchObject({ externalId: sessionId, providerInstanceId: "devin_work" });
    expect(
      preview.sources
        .filter((source) => source.sessionCount > 0)
        .map((source) => source.providerInstanceId),
    ).toEqual(["devin_work"]);
    const request = {
      sync: true,
      projectKey: project.key,
      threadKey: thread.key,
      session: {
        provider: "devin",
        providerInstanceId: ProviderInstanceId.makeUnsafe("devin_work"),
        externalId: sessionId,
      },
    } as const;
    const result = await Effect.runPromise(test.restart().importProject(request));
    expect(result.status).toBe("imported");
    expect(test.importedMessages.get(result.threadId!)?.map((message) => message.text)).toEqual([
      "Synthetic Devin input",
    ]);
    const updated = new DatabaseSync(storePath);
    try {
      updated
        .prepare("INSERT INTO message_nodes VALUES (?, 2, 1, ?, 2)")
        .run(sessionId, JSON.stringify({ role: "assistant", content: "Devin reply" }));
      updated.exec("UPDATE sessions SET main_chain_id=2");
    } finally {
      updated.close();
    }
    await Effect.runPromise(test.restart().syncTranscripts());
    expect(test.importedMessages.get(result.threadId!)?.map((m) => m.text)).toEqual([
      "Synthetic Devin input",
      "Devin reply",
    ]);
    expect(test.importExternalThread).not.toHaveBeenCalled();
    expect(test.stopRuntimeSession).not.toHaveBeenCalled();
    await expect(Effect.runPromise(test.restart().importProject(request))).resolves.toMatchObject({
      threadId: result.threadId,
      status: "already-present",
    });
  });

  it("lists a conversation shared by several accounts once, under the default account", async () => {
    const { root } = await workspace();
    const test = harness({
      root,
      accounts: [
        {
          instanceId: "codex_work",
          provider: "codex",
          catalog: nativeCatalog(root, "codex"),
        },
        {
          instanceId: "codex_off",
          provider: "codex",
          enabled: false,
          catalog: { ...nativeCatalog(root, "codex"), sourceHome: "/unused" },
        },
      ],
    });

    const preview = await test.preview();
    const threads = preview.projects.flatMap((project) => project.threads);
    expect(threads.map((thread) => thread.providerInstanceId)).toEqual(["codex"]);
    expect(
      preview.sources.map((source) => [
        source.providerInstanceId,
        source.enabled,
        source.sessionCount,
        source.error,
      ]),
    ).toEqual([
      ["codex", true, 1, null],
      ["codex_work", true, 0, null],
      // Listed so it can be enabled, but never read.
      ["codex_off", false, 0, null],
    ]);
    expect(preview.sources[1]?.sharedWith).toContain("Codex");
    expect(test.discover.mock.calls.map(([, source]) => source.instanceId)).toEqual(["codex"]);
    // Accounts on one Codex store can continue each other's copies; a disabled one cannot.
    expect(
      preview.sources.map((source) => [
        source.providerInstanceId,
        source.destinations.map((destination) => destination.providerInstanceId),
      ]),
    ).toEqual([
      ["codex", ["codex", "codex_work"]],
      ["codex_work", ["codex_work", "codex"]],
      ["codex_off", ["codex_off", "codex", "codex_work"]],
    ]);
  });

  it.each([
    {
      name: "empty Codex overrides",
      provider: "codex" as const,
      paths: { codexBinaryPath: "", codexHomePath: "" },
      expected: { codex: {} },
    },
    {
      name: "whitespace Codex overrides",
      provider: "codex" as const,
      paths: { codexBinaryPath: "  \t", codexHomePath: " \n " },
      expected: { codex: {} },
    },
    {
      name: "configured Codex executable with default home",
      provider: "codex" as const,
      paths: { codexBinaryPath: "codex" },
      // Account options drop an override equal to the default command, like every launch.
      expected: { codex: {} },
    },
    {
      name: "trimmed Codex overrides",
      provider: "codex" as const,
      paths: { codexBinaryPath: " /custom/bin/codex ", codexHomePath: " /custom/codex-home " },
      expected: { codex: { binaryPath: "/custom/bin/codex", homePath: "/custom/codex-home" } },
    },
    // A Claude copy carries the options its first turn launches with (app-wide
    // settings, then the account's), or that turn refuses to resume it.
    {
      name: "empty Claude executable",
      provider: "claudeAgent" as const,
      paths: { claudeBinaryPath: "" },
      expected: { claudeAgent: { enableArtifacts: false } },
    },
    {
      name: "whitespace Claude executable",
      provider: "claudeAgent" as const,
      paths: { claudeBinaryPath: " \t " },
      expected: { claudeAgent: { enableArtifacts: false } },
    },
    {
      name: "default Claude executable",
      provider: "claudeAgent" as const,
      paths: { claudeBinaryPath: "claude" },
      expected: { claudeAgent: { binaryPath: "claude", enableArtifacts: false } },
    },
    {
      name: "trimmed Claude executable",
      provider: "claudeAgent" as const,
      paths: { claudeBinaryPath: " /custom/bin/claude " },
      expected: { claudeAgent: { binaryPath: "/custom/bin/claude", enableArtifacts: false } },
    },
  ])("passes $name through native copy and history", async ({ provider, paths, expected }) => {
    const { root } = await workspace();
    const test = harness({ root, providers: [provider], paths });
    const result = await Effect.runPromise(test.importProject(await test.request(provider)));

    expect(result.status).toBe("imported");
    expect(test.importExternalThread.mock.calls[0]?.[0].providerOptions).toEqual(expected);
    expect(test.readHistory.mock.calls[0]?.[0].providerOptions).toEqual(expected);
  });

  it("links a physical folder through its alias without copying or creating filesystem entries", async () => {
    const { directory, root } = await workspace();
    await writeFile(path.join(root, "existing.txt"), "unchanged source");
    const alias = path.join(directory, "alias");
    await symlink(root, alias, "dir");
    const test = harness({ root: alias });
    const request = await test.request();
    const before = await readdir(directory, { recursive: true });

    const result = await Effect.runPromise(test.importProject({ ...request, threadKey: null }));

    expect(result.status).toBe("project-linked");
    expect(test.projects).toHaveLength(1);
    expect(test.projects[0]?.workspaceRoot).toBe(root);
    expect(await readdir(directory, { recursive: true })).toEqual(before);
    expect(await readFile(path.join(root, "existing.txt"), "utf8")).toBe("unchanged source");
    expect(test.importExternalThread).not.toHaveBeenCalled();
  });

  it("adds Codex and Claude conversations to the existing project without replacing its metadata", async () => {
    const { root } = await workspace();
    const project = existingProject(root);
    const test = harness({ root, projects: [project], providers: ["codex", "claudeAgent"] });
    const codex = await test.request("codex");
    const claude = await test.request("claudeAgent");

    const first = await Effect.runPromise(test.importProject(codex));
    const second = await Effect.runPromise(test.importProject(claude));

    expect(first.projectId).toBe(project.id);
    expect(second.projectId).toBe(project.id);
    expect(test.projects).toEqual([project]);
    expect(test.threads).toHaveLength(2);
    expect(test.commands.some((command) => command.type.startsWith("project."))).toBe(false);
    expect(test.importExternalThread.mock.calls[0]?.[0].modelSelection).toEqual(
      project.defaultModelSelection,
    );
    expect(test.importExternalThread.mock.calls[1]?.[0].modelSelection.provider).toBe(
      "claudeAgent",
    );
    expect(test.commands.filter((command) => command.type === "thread.create")).toEqual([
      expect.objectContaining({ runtimeMode: "approval-required" }),
      expect.objectContaining({ runtimeMode: "approval-required" }),
    ]);
    expect(test.importExternalThread.mock.calls.map(([input]) => input.runtimeMode)).toEqual([
      "approval-required",
      "approval-required",
    ]);
    expect(test.readHistory.mock.calls.map(([value]) => value.nativeId)).toEqual([
      "codex-original-copy",
      "claudeAgent-original-copy",
    ]);
    expect(test.readHistory.mock.calls[1]?.[0].sourceCwd).toBe(root);
    expect(test.stopRuntimeSession).toHaveBeenCalledTimes(2);
  });

  it("skips a completed source on repeated requests and marks it present in the next preview", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    const first = await Effect.runPromise(test.importProject(request));

    const second = await Effect.runPromise(test.importProject(request));

    expect(second).toEqual({ ...first, status: "already-present" });
    expect(test.importExternalThread).toHaveBeenCalledTimes(1);
    expect(test.threads).toHaveLength(1);
    expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(true);
  });

  it.each(["codex", "claudeAgent"] as const)(
    "reimports a deleted %s conversation with fresh command identities and history",
    async (provider) => {
      const { root } = await workspace();
      const test = harness({ root, providers: [provider] });
      const catalog = test.catalogs.get(provider)!;
      test.catalogs.set(provider, {
        ...catalog,
        sessions: [{ ...catalog.sessions[0]!, archived: true }],
      });
      const request = await test.request();
      const first = await Effect.runPromise(test.importProject(request));
      test.threads[0]!.deletedAt = UPDATED_AT;

      expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(false);
      const second = await Effect.runPromise(test.importProject(request));

      expect(second.status).toBe("imported");
      expect(second.threadId).not.toBe(first.threadId);
      expect(second.projectId).toBe(first.projectId);
      expect(test.threads.filter((thread) => thread.deletedAt === null)).toHaveLength(1);
      expect(test.importedMessages.get(second.threadId!)).toHaveLength(1);
      expect(test.importExternalThread).toHaveBeenCalledTimes(2);
      for (const type of ["thread.create", "thread.messages.import", "thread.archive"]) {
        const commands = test.commands.filter((command) => command.type === type);
        expect(commands).toHaveLength(2);
        expect(commands[0]?.commandId).not.toBe(commands[1]?.commandId);
      }
      expect([...test.origins.values()]).toMatchObject([
        { threadId: second.threadId, status: "completed" },
      ]);
      expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(true);
      await expect(Effect.runPromise(test.importProject(request))).resolves.toEqual({
        ...second,
        status: "already-present",
      });
    },
  );

  it("restarts a deleted pending copy, then reuses its replacement when another retry is needed", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    test.readHistory.mockReturnValueOnce(Effect.fail(new Error("history unavailable")));
    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "history unavailable",
    );
    const deletedThreadId = test.threads[0]!.id;
    test.threads[0]!.deletedAt = UPDATED_AT;

    test.complete.mockReturnValueOnce(Effect.fail(new Error("ledger unavailable")));
    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "ledger unavailable",
    );
    const replacement = [...test.origins.values()][0]!;
    expect(replacement.threadId).not.toBe(deletedThreadId);
    expect(replacement.status).toBe("pending");
    const result = await Effect.runPromise(test.importProject(request));

    expect(result.threadId).toBe(replacement.threadId);
    expect(test.threads.filter((thread) => thread.deletedAt === null)).toHaveLength(1);
    expect(test.importedMessages.get(result.threadId!)).toHaveLength(1);
    expect(test.importExternalThread.mock.calls.map(([input]) => input.threadId)).toEqual([
      deletedThreadId,
      replacement.threadId,
      replacement.threadId,
    ]);
  });

  it.each(["pending", "completed"] as const)(
    "recreates a removed project for a %s import",
    async (status) => {
      const { root } = await workspace();
      const test = harness({ root });
      const request = await test.request();
      if (status === "pending")
        test.readHistory.mockReturnValueOnce(Effect.fail(new Error("history unavailable")));
      await Effect.runPromise(Effect.result(test.importProject(request)));
      const previous = [...test.origins.values()][0]!;
      test.projects[0] = { ...test.projects[0]!, deletedAt: UPDATED_AT };

      expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(false);
      const result = await Effect.runPromise(test.importProject(request));

      expect(result.status).toBe("imported");
      expect(result.projectId).not.toBe(previous.projectId);
      expect(result.threadId).not.toBe(previous.threadId);
      expect(test.projects.filter((project) => project.deletedAt === null)).toHaveLength(1);
      expect(test.importedMessages.get(result.threadId!)).toHaveLength(1);
    },
  );

  it("recovers a completed import whose destination is missing", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    const first = await Effect.runPromise(test.importProject(request));
    test.threads.splice(0);

    expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(false);
    const second = await Effect.runPromise(test.importProject(request));

    expect(second.threadId).not.toBe(first.threadId);
    expect(test.threads).toHaveLength(1);
    expect(test.importedMessages.get(second.threadId!)).toHaveLength(1);
  });

  it("retains a reservation interrupted before its thread was created", async () => {
    const { root } = await workspace();
    const project = existingProject(root);
    const test = harness({ root, projects: [project] });
    const request = await test.request();
    const threadId = ThreadId.makeUnsafe("reserved-before-crash");
    test.origins.set(request.threadKey!, {
      sourceKey: request.threadKey!,
      provider: "codex",
      sourceHome: test.catalogs.get("codex")!.sourceHome,
      externalId: "codex-original",
      projectId: project.id,
      threadId,
      status: "pending",
      createdAt: CREATED_AT,
    });

    const result = await Effect.runPromise(test.importProject(request));

    expect(result.threadId).toBe(threadId);
    expect(test.threads).toHaveLength(1);
    expect(test.importedMessages.get(threadId)).toHaveLength(1);
  });

  it("rechecks physical folder identity when an aliased destination appears after preview", async () => {
    const { directory, root } = await workspace();
    const alias = path.join(directory, "saved-project-alias");
    await symlink(root, alias, "dir");
    const test = harness({ root });
    const request = await test.request();
    const project = existingProject(alias);
    test.projects.push(project);

    const result = await Effect.runPromise(test.importProject(request));

    expect(result.projectId).toBe(project.id);
    expect(test.projects).toEqual([project]);
    expect(test.commands.some((command) => command.type === "project.create")).toBe(false);
  });

  it.each([
    ["codex", { threadId: "codex-original" }],
    ["devin", { schemaVersion: 1, sessionId: "devin-original" }],
  ] as const)(
    "skips a %s session already owned by Synara even without an import origin",
    async (provider, resumeCursor) => {
      const { root } = await workspace();
      const project = existingProject(root);
      const test = harness({ root, projects: [project], providers: [provider] });
      const threadId = ThreadId.makeUnsafe("original-synara-thread");
      test.threads.push({ id: threadId, projectId: project.id, deletedAt: null });
      test.bindings.push({
        threadId,
        projectId: project.id,
        provider,
        cursor: JSON.stringify(resumeCursor),
      });
      const request = await test.request();

      const result = await Effect.runPromise(test.importProject(request));

      expect(result).toEqual({ projectId: project.id, threadId, status: "already-present" });
      expect(test.commands).toEqual([]);
      expect(test.importExternalThread).not.toHaveBeenCalled();
      expect(test.origins.size).toBe(0);
    },
  );

  it("ignores a stale native binding belonging to a deleted conversation", async () => {
    const { root } = await workspace();
    const project = existingProject(root);
    const test = harness({ root, projects: [project] });
    const threadId = ThreadId.makeUnsafe("deleted-native-thread");
    test.threads.push({ id: threadId, projectId: project.id, deletedAt: UPDATED_AT });
    test.bindings.push({
      threadId,
      projectId: project.id,
      provider: "codex",
      cursor: JSON.stringify({ threadId: "codex-original" }),
    });
    const request = await test.request();

    expect((await test.preview()).projects[0]?.threads[0]?.alreadyImported).toBe(false);
    const result = await Effect.runPromise(test.importProject(request));

    expect(result.status).toBe("imported");
    expect(result.threadId).not.toBe(threadId);
    expect(test.importedMessages.get(result.threadId!)).toHaveLength(1);
  });

  it("keeps a pending import attached to its original destination when retrying", async () => {
    const { directory, root } = await workspace();
    const replacement = path.join(directory, "replacement");
    await mkdir(replacement);
    const test = harness({ root });
    const request = await test.request();
    test.readHistory.mockImplementationOnce(() => Effect.fail(new Error("read failed")));
    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow("read failed");

    await expect(
      Effect.runPromise(test.importProject({ ...request, workspaceRoot: replacement })),
    ).rejects.toThrow("keeps its original destination");
    expect(test.importExternalThread).toHaveBeenCalledTimes(1);
    expect(test.projects[0]?.workspaceRoot).toBe(root);
    expect(test.threads).toHaveLength(1);

    await expect(Effect.runPromise(test.importProject(request))).resolves.toMatchObject({
      status: "imported",
    });
  });

  it("retains a failed history reservation, releases the runtime, and retries the same destination", async () => {
    const { root } = await workspace();
    const test = harness({ root, paths: { codexBinaryPath: " ", codexHomePath: " \t " } });
    const request = await test.request();
    test.readHistory.mockImplementationOnce(() => Effect.fail(new Error("history unavailable")));

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "history unavailable",
    );
    const pending = [...test.origins.values()][0]!;
    expect(pending.status).toBe("pending");
    expect(test.stopRuntimeSession).toHaveBeenCalledWith({ threadId: pending.threadId });
    expect(test.importedMessages.size).toBe(0);

    const result = await Effect.runPromise(test.importProject(request));

    expect(result.threadId).toBe(pending.threadId);
    expect(test.projects).toHaveLength(1);
    expect(test.threads).toHaveLength(1);
    expect(test.commands.filter((command) => command.type === "thread.create")).toHaveLength(1);
    expect(test.importExternalThread.mock.calls.map(([value]) => value.threadId)).toEqual([
      pending.threadId,
      pending.threadId,
    ]);
    expect(test.importedMessages.get(pending.threadId)).toHaveLength(1);
    expect(test.origins.get(pending.sourceKey)?.status).toBe("completed");
  });

  it("reuses the persisted initial page without duplication after ledger completion fails", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    test.complete.mockImplementationOnce(() => Effect.fail(new Error("ledger unavailable")));

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "ledger unavailable",
    );
    const pending = [...test.origins.values()][0]!;
    expect(test.importedMessages.get(pending.threadId)).toHaveLength(1);
    await Effect.runPromise(test.importProject(request));

    const messages = test.commands.filter((command) => command.type === "thread.messages.import");
    expect(messages).toHaveLength(1);
    expect(test.readHistory).toHaveBeenCalledTimes(1);
    expect(test.importedMessages.get(pending.threadId)).toHaveLength(1);
    expect(test.origins.get(pending.sourceKey)?.status).toBe("completed");
  });

  it("releases the native runtime when copying fails before history is read", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    test.importExternalThread.mockImplementationOnce(() =>
      Effect.fail(new Error("native fork failed")),
    );

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "native fork failed",
    );

    expect(test.stopRuntimeSession).toHaveBeenCalledTimes(1);
    expect(test.readHistory).not.toHaveBeenCalled();
    expect([...test.origins.values()][0]?.status).toBe("pending");
    expect(test.complete).not.toHaveBeenCalled();
  });

  it("rejects a provider result that still points to the original native session", async () => {
    const { root } = await workspace();
    const test = harness({ root, providers: ["claudeAgent"] });
    const request = await test.request();
    test.importExternalThread.mockImplementationOnce((value) =>
      Effect.succeed({
        threadId: value.threadId,
        resumeCursor: { resume: value.externalThreadId },
      }),
    );

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "independent conversation copy",
    );

    expect(test.stopRuntimeSession).toHaveBeenCalledTimes(1);
    expect(test.readHistory).not.toHaveBeenCalled();
    expect([...test.origins.values()][0]?.status).toBe("pending");
  });

  it("preserves a missing source folder without creating it or inventing a runtime cwd", async () => {
    const { directory } = await workspace();
    const missingRoot = path.join(directory, "removed-project");
    const test = harness({ root: missingRoot });
    const request = await test.request();
    expect((await test.preview()).projects[0]?.directoryExists).toBe(false);

    const result = await Effect.runPromise(test.importProject(request));

    expect(result.status).toBe("imported");
    expect(test.projects[0]?.workspaceRoot).toBe(missingRoot);
    expect(test.importExternalThread.mock.calls[0]?.[0]).toMatchObject({ sourceCwd: missingRoot });
    expect(test.importExternalThread.mock.calls[0]?.[0]).not.toHaveProperty("cwd");
    await expect(access(missingRoot)).rejects.toThrow();
  });

  it.each(["codex"] as const)(
    "preserves a %s monorepo conversation's existing worktree cwd after runtime restart",
    async (provider) => {
      const { directory, root } = await workspace();
      const projectRoot = path.join(root, "apps", "api");
      const worktree = path.join(directory, "external-worktree");
      const sourceCwd = path.join(worktree, "apps", "api", "src");
      const gitDirectory = path.join(root, ".git", "worktrees", "imported");
      await mkdir(gitDirectory, { recursive: true });
      await mkdir(projectRoot, { recursive: true });
      await mkdir(sourceCwd, { recursive: true });
      await writeFile(path.join(worktree, ".git"), `gitdir: ${gitDirectory}\n`);
      const project = existingProject(projectRoot);
      const test = harness({ root: projectRoot, providers: [provider], projects: [project] });
      const catalog = nativeCatalog(projectRoot, provider);
      test.catalogs.set(provider, {
        ...catalog,
        sessions: [{ ...catalog.sessions[0]!, cwd: sourceCwd }],
      });

      const result = await Effect.runPromise(test.importProject(await test.request()));

      expect(result.projectId).toBe(project.id);
      const created = test.commands.find((command) => command.type === "thread.create")!;
      expect(created).toMatchObject({
        envMode: "worktree",
        worktreePath: worktree,
        workingDirectory: sourceCwd,
      });
      expect(test.importExternalThread.mock.calls[0]?.[0]).toMatchObject({
        sourceCwd,
        cwd: sourceCwd,
      });
      expect(resolveThreadWorkspaceCwd({ projectCwd: projectRoot, ...created })).toBe(sourceCwd);
    },
  );

  it("uses an explicitly relinked folder instead of retaining the old worktree cwd", async () => {
    const { directory, root } = await workspace();
    const worktree = path.join(directory, "old-worktree");
    const replacement = path.join(directory, "replacement");
    const gitDirectory = path.join(root, ".git", "worktrees", "imported");
    await mkdir(gitDirectory, { recursive: true });
    await mkdir(worktree);
    await mkdir(replacement);
    await writeFile(path.join(worktree, ".git"), `gitdir: ${gitDirectory}\n`);
    const test = harness({ root });
    const catalog = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...catalog,
      sessions: [{ ...catalog.sessions[0]!, cwd: worktree }],
    });

    await Effect.runPromise(
      test.importProject({ ...(await test.request()), workspaceRoot: replacement }),
    );

    const created = test.commands.find((command) => command.type === "thread.create")!;
    expect(created).toMatchObject({ envMode: "local", worktreePath: null });
    expect(created.workingDirectory).toBeUndefined();
    expect(test.importExternalThread.mock.calls[0]?.[0]).toMatchObject({
      sourceCwd: worktree,
      cwd: replacement,
    });
  });

  it("rejects a nonexistent replacement folder before creating a project or reserving a source", async () => {
    const { directory, root } = await workspace();
    const test = harness({ root });
    const request = await test.request();

    await expect(
      Effect.runPromise(
        test.importProject({
          ...request,
          workspaceRoot: path.join(directory, "missing-replacement"),
        }),
      ),
    ).rejects.toThrow("does not exist");

    expect(test.commands).toEqual([]);
    expect(test.origins.size).toBe(0);
    expect(test.importExternalThread).not.toHaveBeenCalled();
  });

  it("refuses a disabled provider before creating or importing anything", async () => {
    const { root } = await workspace();
    const test = harness({ root, disabled: "codex" });
    const request = await test.request();

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "disabled in Settings",
    );

    expect(test.commands).toEqual([]);
    expect(test.origins.size).toBe(0);
    expect(test.importExternalThread).not.toHaveBeenCalled();
  });

  it("does not mark an import complete when native cleanup fails", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    test.stopRuntimeSession.mockImplementationOnce(() =>
      Effect.fail(new Error("cleanup unproven")),
    );

    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "cleanup unproven",
    );

    expect([...test.origins.values()][0]?.status).toBe("pending");
    expect(test.complete).not.toHaveBeenCalled();
  });
  it.each([
    {
      name: "a non-default Claude account",
      instanceId: "claude_work",
      account: { config: {} },
      expectedOptions: {},
    },
    {
      name: "the default Claude account with a home path",
      instanceId: "claudeAgent",
      account: { config: { homePath: "/accounts/claude-home" } },
      expectedOptions: { homePath: "/accounts/claude-home" },
    },
    {
      name: "the default Claude account with an environment",
      instanceId: "claudeAgent",
      account: { config: {}, environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/accounts/env" }] },
      expectedOptions: { environment: { CLAUDE_CONFIG_DIR: "/accounts/env" } },
    },
  ])(
    "copies and reads $name inside that account's store",
    async ({ instanceId, account, expectedOptions }) => {
      const { root } = await workspace();
      const catalog = {
        ...nativeCatalog(root, "claudeAgent"),
        sourceHome: path.join(path.dirname(root), `claude-${instanceId}`),
      };
      const test = harness({
        root,
        providers: ["claudeAgent"],
        accounts: [{ instanceId, provider: "claudeAgent", ...account, catalog }],
      });
      const preview = await test.preview();
      const project = preview.projects[0]!;
      const thread = project.threads.find((entry) => entry.providerInstanceId === instanceId)!;

      const result = await Effect.runPromise(
        test.importProject({ projectKey: project.key, threadKey: thread.key }),
      );

      expect(result.status).toBe("imported");
      const copy = test.importExternalThread.mock.calls[0]![0];
      expect(copy.modelSelection).toMatchObject({
        provider: "claudeAgent",
        ...(instanceId === "claudeAgent" ? {} : { instanceId }),
      });
      expect(copy.providerOptions?.claudeAgent).toMatchObject(expectedOptions);
      const history = test.readHistory.mock.calls[0]![0];
      expect(history.providerInstanceId).toBe(instanceId);
      // The account's store is not the server's own, so history is read through
      // that account's environment.
      expect(history.claudeEnvironment).toBeDefined();
    },
  );

  it("re-resolves one conversation from its reference after a restart", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const preview = await test.preview();
    const project = preview.projects[0]!;
    const thread = project.threads[0]!;
    const restarted = test.restart();
    test.discover.mockClear();

    const result = await Effect.runPromise(
      restarted.importProject({
        projectKey: project.key,
        threadKey: thread.key,
        session: {
          provider: thread.provider,
          providerInstanceId: thread.providerInstanceId,
          externalId: thread.externalId,
        },
      }),
    );

    expect(result.status).toBe("imported");
    expect(test.discover).not.toHaveBeenCalled();
    expect(test.lookup.mock.calls.map(([provider, , id]) => [provider, id])).toEqual([
      ["codex", "codex-original"],
    ]);
  });

  it("rescans once after a restart when a request carries no reference", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    const restarted = test.restart();
    test.discover.mockClear();

    await expect(Effect.runPromise(restarted.importProject(request))).resolves.toMatchObject({
      status: "imported",
    });
    // A cold server does not know the client's provider selection: one read per account.
    expect(test.discover.mock.calls.map(([provider]) => provider)).toEqual(
      ProjectImportProvider.literals,
    );
  });

  it("names a disabled account instead of asking for a refresh", async () => {
    const { root } = await workspace();
    const catalog = { ...nativeCatalog(root, "codex"), sourceHome: "/accounts/off-home" };
    const test = harness({
      root,
      accounts: [
        {
          instanceId: "codex_off",
          provider: "codex",
          enabled: false,
          config: { homePath: "/accounts/off-home" },
          catalog,
        },
      ],
    });

    await expect(
      Effect.runPromise(
        test.importProject({
          projectKey: "unknown-project",
          threadKey: "unknown-thread",
          session: {
            provider: "codex",
            providerInstanceId: "codex_off",
            externalId: "codex-original",
          },
        }),
      ),
    ).rejects.toThrow(/account is disabled in Settings/);
    expect(test.importExternalThread).not.toHaveBeenCalled();
  });

  it("finds an ID in every account store, default account first, and imports it from a cold server", async () => {
    const { root } = await workspace();
    await mkdir(path.join(root, ".git"));
    const subfolder = path.join(root, "packages", "web");
    await mkdir(subfolder, { recursive: true });
    const id = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";
    const session = {
      ...nativeCatalog(root, "claudeAgent").sessions[0]!,
      id,
      cwd: subfolder,
      projectId: subfolder,
    };
    const defaultCatalog = {
      sourceHome: path.join(path.dirname(root), "claude-default"),
      projects: [{ id: subfolder, title: "web", roots: [subfolder] }],
      sessions: [session],
    };
    const test = harness({
      root,
      providers: ["claudeAgent"],
      accounts: [
        {
          instanceId: "claude_work",
          provider: "claudeAgent",
          config: { homePath: "/accounts/claude-work" },
          catalog: { ...defaultCatalog, sourceHome: path.join(path.dirname(root), "claude-work") },
        },
      ],
    });
    test.catalogs.set("claudeAgent", defaultCatalog);

    const found = await Effect.runPromise(
      test.findProjectImportSessions({ query: `claude --resume ${id}` }),
    );

    expect(found.kind).toBe("id");
    expect(found.hits.map((hit) => hit.thread.providerInstanceId)).toEqual([
      "claudeAgent",
      "claude_work",
    ]);
    const hit = found.hits[0]!;
    expect(hit).toMatchObject({
      location: "subfolder",
      project: { workspaceRoot: root, existingProjectId: null, directoryExists: true },
      thread: { externalId: id, cwd: subfolder, alreadyImported: false },
    });
    expect(test.discover).not.toHaveBeenCalled();
    // The lookup resolves the same project the full catalog lists it under.
    const catalogProject = (await test.preview()).projects[0]!;
    expect(catalogProject.key).toBe(hit.project.key);

    const result = await Effect.runPromise(
      test.restart().importProject({
        projectKey: hit.project.key,
        threadKey: hit.thread.key,
        session: {
          provider: hit.thread.provider,
          providerInstanceId: hit.thread.providerInstanceId,
          externalId: id,
        },
      }),
    );
    expect(result.status).toBe("imported");
    expect(test.projects[0]?.workspaceRoot).toBe(root);
    expect(test.commands.find((command) => command.type === "thread.create")).toMatchObject({
      workingDirectory: subfolder,
      title: session.title,
      createdAt: session.createdAt,
    });

    const again = await Effect.runPromise(test.findProjectImportSessions({ query: id }));
    expect(again.hits[0]?.thread).toMatchObject({
      alreadyImported: true,
      importedThreadId: result.threadId,
    });
    await expect(
      Effect.runPromise(
        test.importProject({ projectKey: hit.project.key, threadKey: hit.thread.key }),
      ),
    ).resolves.toEqual({ ...result, status: "already-present" });
  });

  it("finds worktree conversations under the main checkout", async () => {
    const { directory, root } = await workspace();
    const worktree = path.join(directory, "feature-worktree");
    const gitDirectory = path.join(root, ".git", "worktrees", "feature");
    await mkdir(gitDirectory, { recursive: true });
    await mkdir(worktree);
    await writeFile(path.join(worktree, ".git"), `gitdir: ${gitDirectory}\n`);
    const id = "11111111-1111-4111-8111-111111111111";
    const test = harness({ root, providers: ["claudeAgent"] });
    test.catalogs.set("claudeAgent", {
      sourceHome: path.join(directory, "claude-default"),
      projects: [{ id: worktree, title: "feature-worktree", roots: [worktree] }],
      sessions: [
        {
          ...nativeCatalog(root, "claudeAgent").sessions[0]!,
          id,
          cwd: worktree,
          projectId: worktree,
        },
      ],
    });

    const found = await Effect.runPromise(test.findProjectImportSessions({ query: id }));

    expect(found.hits).toHaveLength(1);
    expect(found.hits[0]).toMatchObject({ location: "worktree", project: { workspaceRoot: root } });
    expect((await test.preview()).projects[0]).toMatchObject({ worktreeCount: 1 });
  });

  it("invalidates recent results and cached project pages when account settings change", async () => {
    const { root } = await workspace();
    const test = harness({ root, providers: [...ProjectImportProvider.literals] });
    const first = await test.preview();
    expect(first.projects[0]?.threads.length).toBeGreaterThan(0);
    for (const [provider, catalog] of test.catalogs)
      test.catalogs.set(provider, { ...catalog, sessions: [], projects: [] });
    test.updateAccountSettings();
    await expect(
      Effect.runPromise(test.listProjectImportThreads({ projectKey: first.projects[0]!.key })),
    ).rejects.toThrow(/no longer/);
    expect(
      (await Effect.runPromise(test.findProjectImportSessions({ query: "" }))).hits,
    ).toHaveLength(0);
  });

  it("lists recent conversations for an empty query and matches titles", async () => {
    const { root } = await workspace();
    const test = harness({ root, providers: ["codex", "claudeAgent"] });

    const recent = await Effect.runPromise(test.findProjectImportSessions({ query: " " }));
    const titled = await Effect.runPromise(
      test.findProjectImportSessions({ query: "CLAUDEAGENT conv", limit: 5 }),
    );

    expect(recent.kind).toBe("recent");
    expect(recent.hits.map((hit) => hit.thread.title).toSorted()).toEqual([
      "claudeAgent conversation",
      "codex conversation",
    ]);
    expect(titled.kind).toBe("title");
    expect(titled.hits.map((hit) => hit.thread.title)).toEqual(["claudeAgent conversation"]);
  });

  it("imports into a chosen project only when its folder contains the conversation", async () => {
    const { directory, root } = await workspace();
    await mkdir(path.join(root, ".git"));
    const subfolder = path.join(root, "src");
    const elsewhere = path.join(directory, "elsewhere");
    await mkdir(subfolder);
    await mkdir(elsewhere);
    const parent: OrchestrationProject = {
      ...existingProject(directory),
      id: ProjectId.makeUnsafe("parent-project"),
    };
    const unrelated: OrchestrationProject = {
      ...existingProject(elsewhere),
      id: ProjectId.makeUnsafe("unrelated-project"),
    };
    const test = harness({ root, projects: [parent, unrelated] });
    const catalog = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...catalog,
      sessions: [{ ...catalog.sessions[0]!, cwd: subfolder }],
    });
    const request = await test.request();
    expect((await test.preview()).projects[0]?.workspaceRoot).toBe(root);

    await expect(
      Effect.runPromise(test.importProject({ ...request, projectId: unrelated.id })),
    ).rejects.toThrow(/outside .*Choose a project whose folder contains it/);
    await expect(
      Effect.runPromise(
        test.importProject({ ...request, projectId: parent.id, workspaceRoot: elsewhere }),
      ),
    ).rejects.toThrow(/not the folder of/);
    expect(test.importExternalThread).not.toHaveBeenCalled();

    const result = await Effect.runPromise(
      test.importProject({ ...request, projectId: parent.id }),
    );

    expect(result).toMatchObject({ projectId: parent.id, status: "imported" });
    expect(test.commands.some((command) => command.type === "project.create")).toBe(false);
    expect(test.commands.find((command) => command.type === "thread.create")).toMatchObject({
      projectId: parent.id,
      workingDirectory: subfolder,
    });
  });

  it("pages a project's conversations newest first with counts and a stable cursor", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const base = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...base,
      sessions: Array.from({ length: 5 }, (_, index) => ({
        ...base.sessions[0]!,
        id: `codex-${index}`,
        title: `Conversation ${index}`,
        updatedAt: new Date(Date.UTC(2026, 8, 1 + index)).toISOString(),
        archived: index === 0,
      })),
    });

    const preview = await Effect.runPromise(
      test.listProjectImports({ providers: ["codex"], threadLimit: 2 }),
    );
    const project = preview.projects[0]!;
    expect(project).toMatchObject({
      threadCount: 5,
      archivedCount: 1,
      importedCount: 0,
      pendingByAccount: [{ providerInstanceId: "codex", active: 4, archived: 1 }],
    });
    expect(project.threads.map((thread) => thread.title)).toEqual([
      "Conversation 4",
      "Conversation 3",
    ]);

    const titles: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await Effect.runPromise(
        test.listProjectImportThreads({
          projectKey: project.key,
          limit: 2,
          ...(cursor ? { cursor } : {}),
        }),
      );
      titles.push(...page.threads.map((thread) => thread.title));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(titles).toEqual([4, 3, 2, 1, 0].map((index) => `Conversation ${index}`));

    const archived = await Effect.runPromise(
      test.listProjectImportThreads({ projectKey: project.key, archived: "only" }),
    );
    expect(archived).toEqual({
      threads: [expect.objectContaining({ title: "Conversation 0" })],
      nextCursor: null,
    });
    await expect(
      Effect.runPromise(
        test.listProjectImportThreads({ projectKey: project.key, cursor: "not-a-cursor" }),
      ),
    ).rejects.toThrow("Invalid conversation page cursor");
  });

  it.each(["archived", "disabled"])(
    "does not recommend a project with only %s chats",
    async (reason) => {
      const { root } = await workspace();
      const test = harness({
        root,
        now: () => Date.parse(UPDATED_AT),
        ...(reason === "disabled" ? { disabled: "codex" as const } : {}),
      });
      const base = nativeCatalog(root, "codex");
      test.catalogs.set("codex", {
        ...base,
        sessions: [{ ...base.sessions[0]!, archived: reason === "archived" }],
      });
      expect((await test.preview()).projects).toMatchObject([
        { threadCount: 1, recommended: false },
      ]);
    },
  );

  it("recommends recent projects with conversations left and sorts by activity", async () => {
    const { directory, root } = await workspace();
    const older = path.join(directory, "older");
    await mkdir(older);
    const now = Date.parse("2026-09-10T00:00:00.000Z");
    const test = harness({ root, now: () => now });
    const base = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...base,
      projects: [...base.projects, { id: "native-older", title: "Older", roots: [older] }],
      sessions: [
        { ...base.sessions[0]!, updatedAt: "2026-09-08T00:00:00.000Z" },
        {
          ...base.sessions[0]!,
          id: "codex-older",
          cwd: older,
          projectId: "native-older",
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
      ],
    });

    const first = await test.preview();
    expect(first.projects.map((project) => [project.title, project.recommended])).toEqual([
      ["Native project", true],
      ["Older", false],
    ]);

    await Effect.runPromise(test.importProject(await test.request()));
    const second = await test.preview();
    expect(second.projects[0]).toMatchObject({
      importedCount: 1,
      recommended: false,
      pendingByAccount: [],
    });
  });

  it("suggests the one same-named folder next to a known project for a moved folder", async () => {
    const { directory, root } = await workspace();
    const moved = path.join(directory, "old-place", "app");
    const relocated = path.join(directory, "app");
    await mkdir(relocated);
    const test = harness({ root });
    const base = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...base,
      projects: [...base.projects, { id: "native-moved", title: "app", roots: [moved] }],
      sessions: [
        ...base.sessions,
        { ...base.sessions[0]!, id: "codex-moved", cwd: moved, projectId: "native-moved" },
      ],
    });

    const preview = await test.preview();

    expect(preview.projects.find((project) => project.workspaceRoot === moved)).toMatchObject({
      directoryExists: false,
      suggestedWorkspaceRoot: relocated,
    });
    expect(
      preview.projects.find((project) => project.workspaceRoot === root)?.suggestedWorkspaceRoot,
    ).toBeNull();
  });

  it("hides Synara's own import copies from the catalog, thread pages and lookups", async () => {
    const { root } = await workspace();
    const test = harness({ root, providers: ["claudeAgent"] });
    const base = nativeCatalog(root, "claudeAgent");
    const original = { ...base.sessions[0]!, id: "aaaaaaaa-1111-4111-8111-111111111111" };
    const copyId = "bbbbbbbb-2222-4222-8222-222222222222";
    // Not a copy: a title is never evidence, only the import ledger is.
    const lookalike = {
      ...original,
      id: "cccccccc-3333-4333-8333-333333333333",
      title: `${original.title} (fork)`,
      updatedAt: "2026-09-01T12:00:00.000Z",
    };
    test.catalogs.set("claudeAgent", { ...base, sessions: [original, lookalike] });
    test.importExternalThread.mockImplementationOnce((nativeInput) =>
      Effect.succeed({ threadId: nativeInput.threadId, resumeCursor: { resume: copyId } }),
    );
    const project = (await test.preview()).projects[0]!;
    const imported = await Effect.runPromise(
      test.importProject({
        projectKey: project.key,
        threadKey: project.threads.find((thread) => thread.externalId === original.id)!.key,
      }),
    );
    // The provider store now also holds the native copy the import created.
    const copy = {
      ...original,
      id: copyId,
      title: `${original.title} (fork)`,
      updatedAt: "2026-09-03T10:00:00.000Z",
    };
    test.catalogs.set("claudeAgent", { ...base, sessions: [original, lookalike, copy] });

    const preview = await test.preview();
    const listed = preview.projects.flatMap((entry) => entry.threads);
    expect(listed.map((thread) => [thread.externalId, thread.alreadyImported])).toEqual([
      [original.id, true],
      [lookalike.id, false],
    ]);
    expect(listed[0]?.importedThreadId).toBe(imported.threadId);
    expect(preview.projects[0]).toMatchObject({ threadCount: 2, importedCount: 1 });
    expect(preview.sources[0]).toMatchObject({ sessionCount: 2 });
    const page = await Effect.runPromise(
      test.listProjectImportThreads({ projectKey: preview.projects[0]!.key }),
    );
    expect(page.threads.map((thread) => thread.externalId)).toEqual([original.id, lookalike.id]);
    const recent = await Effect.runPromise(test.findProjectImportSessions({ query: "" }));
    expect(recent.hits.map((hit) => hit.thread.externalId)).toEqual([original.id, lookalike.id]);
    const titled = await Effect.runPromise(test.findProjectImportSessions({ query: "(fork)" }));
    expect(titled.hits.map((hit) => hit.thread.externalId)).toEqual([lookalike.id]);
    const byCopyId = await Effect.runPromise(
      test.findProjectImportSessions({ query: `claude --resume ${copyId}` }),
    );
    expect(byCopyId).toMatchObject({ kind: "id", hits: [] });
    const byOriginalId = await Effect.runPromise(
      test.findProjectImportSessions({ query: original.id }),
    );
    expect(byOriginalId.hits.map((hit) => hit.thread)).toMatchObject([
      { externalId: original.id, alreadyImported: true, importedThreadId: imported.threadId },
    ]);
  });

  it("keeps hiding a copy named only by its origin's binding, or after its thread was deleted", async () => {
    const { root } = await workspace();
    const test = harness({ root });
    const request = await test.request();
    test.readHistory.mockReturnValueOnce(Effect.fail(new Error("history unavailable")));
    await expect(Effect.runPromise(test.importProject(request))).rejects.toThrow(
      "history unavailable",
    );
    const origin = [...test.origins.values()][0]!;
    // The copy exists and is bound, but its first history page was never saved.
    test.bindings.push({
      threadId: origin.threadId,
      projectId: origin.projectId,
      provider: "codex",
      cursor: JSON.stringify({ threadId: "codex-original-copy" }),
    });
    const base = nativeCatalog(root, "codex");
    const copy = { ...base.sessions[0]!, id: "codex-original-copy", title: "Copy" };
    test.catalogs.set("codex", { ...base, sessions: [base.sessions[0]!, copy] });

    const pending = await test.preview();
    expect(pending.projects[0]?.threads.map((thread) => thread.externalId)).toEqual([
      "codex-original",
    ]);

    await Effect.runPromise(test.importProject(request));
    test.bindings.splice(0);
    test.threads[0]!.deletedAt = UPDATED_AT;
    const deleted = await test.preview();
    expect(
      deleted.projects[0]?.threads.map((thread) => [thread.externalId, thread.alreadyImported]),
    ).toEqual([["codex-original", false]]);
  });

  it("loads older imported history while a batch is still copying", async () => {
    const { directory, root } = await workspace();
    const codexHome = path.join(directory, "codex-home");
    const test = harness({ root, paths: { codexHomePath: codexHome } });
    const base = nativeCatalog(root, "codex");
    test.catalogs.set("codex", {
      ...base,
      sessions: [base.sessions[0]!, { ...base.sessions[0]!, id: "codex-second" }],
    });
    test.readHistory.mockImplementation((historyInput) =>
      Effect.succeed({
        nextCursor: historyInput.cursor ? null : "older",
        messages: [
          {
            messageId: MessageId.makeUnsafe(
              `import:${historyInput.threadId}:${historyInput.cursor ?? "first"}`,
            ),
            role: "user",
            text: "Imported fixture message",
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
          },
        ],
      }),
    );
    const preview = await test.preview();
    const project = preview.projects[0]!;
    const [first, second] = project.threads;
    const done = await Effect.runPromise(
      test.importProject({ projectKey: project.key, threadKey: first!.key }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    test.importExternalThread.mockImplementationOnce((nativeInput) =>
      Effect.promise(() => gate).pipe(
        Effect.as({ threadId: nativeInput.threadId, resumeCursor: { threadId: "second-copy" } }),
      ),
    );
    const batch = Effect.runPromise(
      test.importProject({ projectKey: project.key, threadKey: second!.key }),
    );
    await vi.waitFor(() => expect(test.importExternalThread).toHaveBeenCalledTimes(2));

    const older = await Effect.runPromise(
      test.loadProjectImportHistory({ threadId: done.threadId!, cursor: "1" }),
    );

    expect(older.messages).toHaveLength(1);
    release();
    await expect(batch).resolves.toMatchObject({ status: "imported" });
  });
});

describe("continuing an imported conversation with another account", () => {
  async function claudeAccounts() {
    const { directory, root } = await workspace();
    const defaultStore = path.join(directory, "default-claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", defaultStore);
    const emptyCatalog = (name: string): NativeProjectImportCatalog => ({
      sourceHome: path.join(directory, name),
      projects: [],
      sessions: [],
    });
    const test = harness({
      root,
      providers: ["claudeAgent"],
      accounts: [
        { instanceId: "claude_work", provider: "claudeAgent", catalog: emptyCatalog("work") },
        { instanceId: "claude_home", provider: "claudeAgent", catalog: emptyCatalog("home") },
        {
          instanceId: "claude_off",
          provider: "claudeAgent",
          enabled: false,
          catalog: emptyCatalog("off"),
        },
      ],
    });
    const preview = await test.preview();
    const project = preview.projects[0]!;
    const thread = project.threads.find((entry) => entry.providerInstanceId === "claudeAgent")!;
    const request: ImportProjectInput = { projectKey: project.key, threadKey: thread.key };
    return { test, preview, request, defaultStore, directory, root };
  }

  it("offers every enabled Claude account, the account the conversation was found in first", async () => {
    const { test, preview } = await claudeAccounts();

    expect(
      preview.sources.map((source) => [
        source.providerInstanceId,
        source.destinations.map((destination) => destination.providerInstanceId),
      ]),
    ).toEqual([
      ["claudeAgent", ["claudeAgent", "claude_work", "claude_home"]],
      ["claude_work", ["claude_work", "claudeAgent", "claude_home"]],
      ["claude_home", ["claude_home", "claudeAgent", "claude_work"]],
      ["claude_off", ["claude_off", "claudeAgent", "claude_work", "claude_home"]],
    ]);
    expect(preview.sources[0]?.destinations[1]).toEqual({
      providerInstanceId: "claude_work",
      accountLabel: expect.any(String),
    });
    const recent = await Effect.runPromise(test.findProjectImportSessions({ query: "" }));
    expect(recent.hits[0]?.destinations).toEqual(preview.sources[0]?.destinations);
  });

  it("copies in the source store, moves the copy to the chosen account and reads it there", async () => {
    const { test, request, defaultStore, directory } = await claudeAccounts();
    test.readHistory.mockImplementation((historyInput) =>
      Effect.succeed({
        nextCursor: historyInput.cursor ? null : "older",
        messages: [
          {
            messageId: MessageId.makeUnsafe(
              `import:${historyInput.threadId}:${historyInput.cursor ?? "first"}`,
            ),
            role: "user",
            text: "Imported fixture message",
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
          },
        ],
      }),
    );

    const result = await Effect.runPromise(
      test.importProject({ ...request, destinationProviderInstanceId: "claude_work" }),
    );

    expect(result.status).toBe("imported");
    const copy = test.importExternalThread.mock.calls[0]![0];
    expect(copy.modelSelection).toMatchObject({
      provider: "claudeAgent",
      instanceId: "claude_work",
    });
    expect(copy.sourceProviderInstanceId).toBe("claudeAgent");
    // Bound with the options the destination's first turn launches with (app-wide
    // Claude settings, then the account's), or that turn refuses to resume the copy.
    expect(copy.providerOptions).toEqual({
      claudeAgent: { binaryPath: "claude", enableArtifacts: false },
    });
    const relocation = test.relocateClaudeCopy.mock.calls[0]![0];
    expect(relocation).toMatchObject({
      sessionId: "claudeAgent-original-copy",
      fromConfigDir: defaultStore,
    });
    const workStore = relocation.toConfigDir;
    expect(workStore.startsWith(path.join(directory, "server-state"))).toBe(true);
    const history = test.readHistory.mock.calls[0]![0];
    expect(history).toMatchObject({
      providerInstanceId: "claude_work",
      nativeId: "claudeAgent-original-copy",
      sourceHome: workStore,
    });
    expect(claudeConfigDirForEnvironment(history.claudeEnvironment!)).toBe(workStore);
    // The copy is bound before it moves, and moved before its history is read.
    expect(test.importExternalThread.mock.invocationCallOrder[0]!).toBeLessThan(
      test.relocateClaudeCopy.mock.invocationCallOrder[0]!,
    );
    expect(test.relocateClaudeCopy.mock.invocationCallOrder[0]!).toBeLessThan(
      test.readHistory.mock.invocationCallOrder[0]!,
    );
    const created = test.commands.find((command) => command.type === "thread.create");
    expect(created?.type === "thread.create" && created.modelSelection).toMatchObject({
      instanceId: "claude_work",
    });
    expect(created?.type === "thread.create" && created.runtimeMode).toBe("approval-required");
    const sessionSet = test.commands.find((command) => command.type === "thread.session.set");
    expect(sessionSet?.type === "thread.session.set" && sessionSet.session.providerInstanceId).toBe(
      "claude_work",
    );

    // Older pages are read from the account the copy now lives in.
    const older = await Effect.runPromise(
      test.loadProjectImportHistory({ threadId: result.threadId!, cursor: "1" }),
    );
    expect(older.messages).toHaveLength(1);
    const paged = test.readHistory.mock.calls.at(-1)![0];
    expect(paged).toMatchObject({
      providerInstanceId: "claude_work",
      sourceHome: workStore,
      cursor: "older",
    });
    expect(claudeConfigDirForEnvironment(paged.claudeEnvironment!)).toBe(workStore);

    // The copy shows up in the destination store's history: it stays hidden there,
    // and the original stays listed as imported.
    const base = nativeCatalog(path.dirname(path.dirname(workStore)), "claudeAgent");
    test.discover.mockImplementation(async (provider, source) =>
      source.instanceId === "claude_work"
        ? {
            sourceHome: workStore,
            projects: [],
            sessions: [
              {
                ...test.catalogs.get("claudeAgent")!.sessions[0]!,
                id: "claudeAgent-original-copy",
                title: `${base.sessions[0]!.title} (fork)`,
              },
            ],
          }
        : source.instanceId === "claudeAgent"
          ? test.catalogs.get(provider)!
          : { sourceHome: path.join(directory, source.instanceId), projects: [], sessions: [] },
    );
    const after = await test.preview();
    expect(
      after.projects
        .flatMap((project) => project.threads)
        .map((thread) => [thread.externalId, thread.providerInstanceId, thread.alreadyImported]),
    ).toEqual([["claudeAgent-original", "claudeAgent", true]]);
    expect(
      after.sources.find((source) => source.providerInstanceId === "claude_work")?.sessionCount,
    ).toBe(0);
  });

  it("finishes an interrupted move into the account its first attempt chose", async () => {
    const { test, request } = await claudeAccounts();
    test.relocateClaudeCopy.mockRejectedValueOnce(new Error("disk full"));

    await expect(
      Effect.runPromise(
        test.importProject({ ...request, destinationProviderInstanceId: "claude_work" }),
      ),
    ).rejects.toThrow("disk full");
    const origin = [...test.origins.values()][0]!;
    expect(origin.status).toBe("pending");
    expect(test.readHistory).not.toHaveBeenCalled();
    expect(test.stopRuntimeSession).toHaveBeenCalledWith({ threadId: origin.threadId });

    // The retry names another account; the copy already belongs to the first one.
    const retried = await Effect.runPromise(
      test.importProject({ ...request, destinationProviderInstanceId: "claude_home" }),
    );

    expect(retried).toMatchObject({ status: "imported", threadId: origin.threadId });
    expect(
      test.importExternalThread.mock.calls.map(([call]) => [
        call.modelSelection.instanceId,
        call.sourceProviderInstanceId,
      ]),
    ).toEqual([
      ["claude_work", "claudeAgent"],
      ["claude_work", "claudeAgent"],
    ]);
    expect(test.relocateClaudeCopy.mock.calls.map(([call]) => call.sessionId)).toEqual([
      "claudeAgent-original-copy",
      "claudeAgent-original-copy",
    ]);
    expect(test.readHistory.mock.calls[0]![0].providerInstanceId).toBe("claude_work");
    expect(test.threads).toHaveLength(1);
    expect(test.origins.size).toBe(1);
  });

  it("keeps the first attempt's account when its copy was never made", async () => {
    const { test, request } = await claudeAccounts();
    test.importExternalThread.mockReturnValueOnce(
      Effect.fail(new Error("Wait for the source Claude conversation to finish its turn")),
    );

    await expect(
      Effect.runPromise(
        test.importProject({ ...request, destinationProviderInstanceId: "claude_work" }),
      ),
    ).rejects.toThrow("finish its turn");
    expect(test.relocateClaudeCopy).not.toHaveBeenCalled();

    await Effect.runPromise(
      test.importProject({ ...request, destinationProviderInstanceId: "claude_home" }),
    );

    expect(test.importExternalThread.mock.calls.at(-1)![0].modelSelection.instanceId).toBe(
      "claude_work",
    );
    expect(test.relocateClaudeCopy.mock.calls[0]![0].sessionId).toBe("claudeAgent-original-copy");
  });

  it.each([
    { destination: "claude_missing", error: /no longer exists/ },
    { destination: "claude_off", error: /disabled in Settings/ },
    { destination: "codex", error: /can only continue with a Claude account/ },
  ])("refuses $destination before creating anything", async ({ destination, error }) => {
    const { test, request } = await claudeAccounts();

    await expect(
      Effect.runPromise(
        test.importProject({
          ...request,
          destinationProviderInstanceId: ProviderInstanceId.makeUnsafe(destination),
        }),
      ),
    ).rejects.toThrow(error);
    expect(test.importExternalThread).not.toHaveBeenCalled();
    expect(test.origins.size).toBe(0);
    expect(test.commands.some((command) => command.type === "thread.create")).toBe(false);
  });

  async function codexAccounts() {
    const { directory, root } = await workspace();
    const sharedHome = path.join(directory, "codex-shared");
    const otherHome = path.join(directory, "codex-other");
    await mkdir(sharedHome);
    await mkdir(otherHome);
    const test = harness({
      root,
      paths: { codexHomePath: sharedHome },
      accounts: [
        {
          instanceId: "codex_work",
          provider: "codex",
          config: { homePath: sharedHome },
          catalog: { sourceHome: sharedHome, projects: [], sessions: [] },
        },
        {
          instanceId: "codex_other",
          provider: "codex",
          config: { homePath: otherHome },
          catalog: { sourceHome: otherHome, projects: [], sessions: [] },
        },
      ],
    });
    const preview = await test.preview();
    const project = preview.projects[0]!;
    const thread = project.threads.find((entry) => entry.providerInstanceId === "codex")!;
    return {
      test,
      preview,
      request: { projectKey: project.key, threadKey: thread.key },
      sharedHome,
    };
  }

  it("continues a Codex copy with an account reading the same store, without moving files", async () => {
    const { test, preview, request, sharedHome } = await codexAccounts();
    expect(
      preview.sources.map((source) => [
        source.providerInstanceId,
        source.destinations.map((destination) => destination.providerInstanceId),
      ]),
    ).toEqual([
      ["codex", ["codex", "codex_work"]],
      ["codex_work", ["codex_work", "codex"]],
      ["codex_other", ["codex_other"]],
    ]);

    const result = await Effect.runPromise(
      test.importProject({ ...request, destinationProviderInstanceId: "codex_work" }),
    );

    expect(result.status).toBe("imported");
    const copy = test.importExternalThread.mock.calls[0]![0];
    expect(copy.modelSelection).toMatchObject({ provider: "codex", instanceId: "codex_work" });
    expect(copy.providerOptions?.codex).toMatchObject({
      homePath: sharedHome,
      accountId: "codex_work",
    });
    expect(copy.sourceProviderInstanceId).toBeUndefined();
    expect(test.relocateClaudeCopy).not.toHaveBeenCalled();
    expect(test.readHistory.mock.calls[0]![0]).toMatchObject({
      providerInstanceId: "codex_work",
      sourceHome: sharedHome,
    });
  });

  it("refuses a Codex account that reads a different store", async () => {
    const { test, request } = await codexAccounts();

    await expect(
      Effect.runPromise(
        test.importProject({ ...request, destinationProviderInstanceId: "codex_other" }),
      ),
    ).rejects.toThrow(/can only continue with an account that reads the same history/);
    expect(test.importExternalThread).not.toHaveBeenCalled();
    expect(test.origins.size).toBe(0);
    expect(test.commands.some((command) => command.type === "thread.create")).toBe(false);
  });
});
