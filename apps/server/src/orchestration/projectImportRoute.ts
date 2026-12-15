// FILE: projectImportRoute.ts
// Purpose: Discover and import provider conversations and local transcript exports.
// Layer: Server orchestration (project import)

import { resolveCodexImportHome } from "../codexHomePaths";
import { homedir } from "node:os";
import nodePath from "node:path";
import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
  PROVIDER_DISPLAY_NAMES,
  PROJECT_IMPORT_THREAD_PREVIEW_LIMIT,
  ProjectId,
  ThreadId,
  type FindProjectImportSessionsInput,
  type FindProjectImportSessionsResult,
  type LoadProjectImportHistoryInput,
  type ImportProjectInput,
  type ImportProjectResult,
  type ListProjectImportsInput,
  type ListProjectImportsResult,
  type ListProjectImportThreadsInput,
  type ListProjectImportThreadsResult,
  type ModelSelection,
  type OrchestrationReadModel,
  type ProjectImportDestination,
  ProjectImportProvider,
  type ProjectImportSessionHit,
  type ProjectImportSessionRef,
  type ProjectImportThread,
  type ProviderInstanceId,
  type ProviderStartOptions,
} from "@synara/contracts";
import { isRecommendedProjectImport, parseProjectImportQuery } from "@synara/shared/projectImport";
import { mergeProviderStartOptions } from "@synara/shared/providerInstances";
import { providerStartOptionsFromServerSettings } from "@synara/shared/serverSettings";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import { Effect } from "effect";
import type {
  ProjectImportRepository,
  ProjectImportOrigin,
  ProjectImportHistoryState,
} from "../persistence/projectImportRepository";
import { relocateClaudeImportedCopy } from "../provider/claudeImportedCopyRelocation";
import { publishPreparedClaudeImportCopy } from "../provider/claudeImportCopy";
import { discoverClaudeProjects, lookupClaudeSession } from "../provider/claudeProjectImport";
import {
  claudeConfigDirForEnvironment,
  listClaudeSessionsInEnvironment,
  readClaudeSessionInfoInEnvironment,
} from "../provider/claudeSessionStore";
import { discoverCodexProjects } from "../provider/codexProjectImport";
import { discoverLocalTranscripts } from "../provider/localTranscriptImport";
import { ensurePrivateDirectorySync } from "../privatePathPermissions";
import { discoverDevinProjects, lookupDevinSession } from "../provider/devinProjectImport";
import { devinStorePathForEnvironment } from "../provider/devinSessionHistory";
import { ensureProviderEnabled } from "../provider/enabledProviderAdapter";
import { makeKeyedLock } from "../provider/keyedLock";
import type { NativeProjectImportCatalog } from "../provider/projectImportTypes";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ServerSettingsShape } from "../serverSettings";
import {
  availableImportEntry,
  buildProjectImportCatalog,
  compareImportThreads,
  type ResolvedImportProject,
  type ResolvedImportSession,
} from "./projectImportCatalog";
import { pageProjectImportThreads, projectImportLocation } from "./projectImportLookup";
import {
  canonicalImportPath,
  findImportGitWorkspace,
  importDirectoryExists,
  importPathIdentity,
} from "./projectImportPaths";
import {
  makeProjectImportHistoryReader,
  nativeImportId,
  ProjectImportError,
  projectImportPromise,
} from "./projectImportHistory";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import { makeProjectImportDestinations } from "./projectImportDestinations";
import {
  displayProjectImportPath,
  isScannableProjectImportSource,
  projectImportDestinations,
  type ProjectImportSource,
  resolveProjectImportAccountStores,
  resolveProjectImportSourceHome,
  resolveProjectImportSources,
} from "./projectImportSources";

interface ProjectImportRouteOptions {
  readonly repository: ProjectImportRepository;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService: ProviderServiceShape;
  readonly providerAdapterRegistry: ProviderAdapterRegistryShape;
  readonly serverSettings: ServerSettingsShape;
  /** Reads one account's newest sessions, at most `limit` (plus `truncated`). */
  readonly discover?: (
    provider: ProjectImportProvider,
    source: ProjectImportSource,
    options: { readonly limit: number },
  ) => Promise<NativeProjectImportCatalog>;
  /** Finds one native ID in one account without scanning the rest of its store. */
  readonly lookup?: (
    provider: ProjectImportProvider,
    source: ProjectImportSource,
    externalId: string,
  ) => Promise<NativeProjectImportCatalog>;
  readonly readHistory?: ReturnType<typeof makeProjectImportHistoryReader>;
  /** Moves a Claude copy into the store of the account it continues with. */
  readonly relocateClaudeCopy?: typeof relocateClaudeImportedCopy;
  /** Server paths used to derive isolated account homes, matching the runtime. */
  readonly homeDir?: string;
  readonly stateDir?: string;
  /** Clock for the recommended-project window. */
  readonly now?: () => number;
}

const CATALOG_TTL_MS = 30 * 60 * 1000;
const IMPORT_PROVIDERS = ProjectImportProvider.literals;

type ReadModelProject = OrchestrationReadModel["projects"][number];

interface SourceResult {
  readonly source: ProjectImportSource;
  /** Canonical store path; null when it could not be resolved. */
  readonly home: string | null;
  /** The first account reading the same store; it lists the shared conversations. */
  readonly sharedOwner: ProjectImportSource | null;
  readonly catalog: NativeProjectImportCatalog | null;
  readonly error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expandImportRoot(rawRoot: string): string {
  return rawRoot.startsWith("~/") ? nodePath.join(homedir(), rawRoot.slice(2)) : rawRoot;
}

function sessionMatchesRef(session: ResolvedImportSession, ref: ProjectImportSessionRef): boolean {
  return (
    session.provider === ref.provider &&
    session.id === ref.externalId &&
    (session.providerInstanceId ?? session.provider) === ref.providerInstanceId
  );
}

/** Drops Synara's own import copies (`provider:nativeId`) from what each account read. */
function withoutImportCopies(
  results: ReadonlyArray<SourceResult>,
  copies: ReadonlySet<string>,
): ReadonlyArray<SourceResult> {
  if (copies.size === 0) return results;
  return results.map((result) =>
    result.catalog
      ? {
          ...result,
          catalog: {
            ...result.catalog,
            sessions: result.catalog.sessions.filter(
              (session) => !copies.has(`${result.source.provider}:${session.id}`),
            ),
          },
        }
      : result,
  );
}

function claudeStoreOf(account: ProjectImportSource): string {
  return account.claudeConfigDir ?? claudeConfigDirForEnvironment(account.environment);
}

function destinationView(source: ProjectImportSource): ProjectImportDestination {
  return {
    providerInstanceId: source.instanceId,
    ...(source.accountLabel !== undefined ? { accountLabel: source.accountLabel } : {}),
  };
}

function accountLabelsOf(sources: ReadonlyArray<ProjectImportSource>): ReadonlyMap<string, string> {
  return new Map(
    sources.flatMap((source) =>
      source.accountLabel !== undefined
        ? [[source.instanceId as string, source.accountLabel] as const]
        : [],
    ),
  );
}

export function makeProjectImportHandlers(options: ProjectImportRouteOptions) {
  const projects = new Map<
    string,
    { project: ResolvedImportProject; expiresAt: number; revision: number }
  >();
  const sessions = new Map<
    string,
    { session: ResolvedImportSession; projectKey: string; expiresAt: number }
  >();
  let latestScan:
    | {
        readonly revision: number;
        readonly providers: ReadonlyArray<ProjectImportProvider>;
        readonly projects: ReadonlyArray<ResolvedImportProject>;
        readonly failures: ReadonlyArray<SourceResult>;
        readonly expiresAt: number;
      }
    | undefined;
  // One native copy at a time bounds subprocesses, and serializes project creation
  // and origin reservations across browser clients sharing this server.
  const imports = makeKeyedLock<string>();
  const now = options.now ?? Date.now;
  const codexImportHome = options.stateDir ? resolveCodexImportHome(options.stateDir) : undefined;
  const readHistory =
    options.readHistory ?? makeProjectImportHistoryReader(options.providerAdapterRegistry);
  const relocateClaudeCopy = options.relocateClaudeCopy ?? relocateClaudeImportedCopy;
  const unassignedRoot = (source: ProjectImportSource) =>
    nodePath.join(
      options.stateDir ?? options.homeDir ?? homedir(),
      "import-workspaces",
      source.instanceId,
      PROVIDER_DISPLAY_NAMES[source.provider] + " chats",
    );
  const localCatalog = async (
    source: ProjectImportSource,
    filter: { limit?: number; externalId?: string },
  ) =>
    discoverLocalTranscripts({
      provider: source.provider,
      home: await resolveProjectImportSourceHome(source),
      exportDir: source.exportDir!,
      unassignedRoot: unassignedRoot(source),
      ...filter,
    });
  const discover =
    options.discover ??
    ((provider, source, { limit }) => {
      if (provider === "codex") {
        return discoverCodexProjects({
          env: source.environment,
          limit,
          ...(source.codexHomePath ? { homePath: source.codexHomePath } : {}),
        });
      }
      if (provider === "devin") {
        return discoverDevinProjects({
          dbPath: devinStorePathForEnvironment(source.environment),
          limit,
        });
      }
      if (source.exportDir) return localCatalog(source, { limit });
      const claudeEnvironment = source.claudeEnvironment;
      return discoverClaudeProjects({
        limit,
        ...(source.claudeConfigDir ? { configDir: source.claudeConfigDir } : {}),
        ...(claudeEnvironment
          ? {
              listSessions: (listOptions) =>
                listClaudeSessionsInEnvironment(claudeEnvironment, listOptions),
            }
          : {}),
      });
    });
  const lookup =
    options.lookup ??
    ((provider, source, externalId) => {
      if (provider === "codex") {
        return discoverCodexProjects({
          env: source.environment,
          threadIds: [externalId],
          ...(source.codexHomePath ? { homePath: source.codexHomePath } : {}),
        });
      }
      if (provider === "devin") {
        return lookupDevinSession({
          dbPath: devinStorePathForEnvironment(source.environment),
          sessionId: externalId,
        });
      }
      if (source.exportDir) return localCatalog(source, { externalId });
      return lookupClaudeSession({
        sessionId: externalId,
        ...(source.claudeConfigDir ? { configDir: source.claudeConfigDir } : {}),
        getSessionInfo: (sessionId) =>
          readClaudeSessionInfoInEnvironment({
            sessionId,
            environment: source.claudeEnvironment,
          }),
      });
    });
  const sourcePaths = { homeDir: options.homeDir, stateDir: options.stateDir };
  const displayHome = (value: string) =>
    displayProjectImportPath(value, options.homeDir ?? homedir());

  const saveOlderPageBoundary = Effect.fn(function* (state: ProjectImportHistoryState) {
    const page = state.pending;
    if (
      page?.nextCursor &&
      !(yield* options.repository.getHistory(state.threadId, state.revision + 1))
    ) {
      yield* options.repository.saveHistory({
        ...state,
        pending: null,
        cursor: page.nextCursor,
        before: page.messages[0]?.createdAt ?? state.before,
        revision: state.revision + 1,
      });
    }
  });

  const applyInitialHistoryPage = Effect.fn(function* (state: ProjectImportHistoryState) {
    const page = state.pending;
    if (!page) return;
    for (let offset = 0; offset < page.messages.length; offset += 20) {
      yield* options.orchestrationEngine.dispatch({
        type: "thread.messages.import",
        commandId: CommandId.makeUnsafe(`project-import:${state.threadId}:history:0:${offset}`),
        threadId: state.threadId,
        messages: page.messages.slice(offset, offset + 20),
        createdAt: state.sourceCreatedAt,
      });
    }
    yield* saveOlderPageBoundary(state);
    yield* options.repository.saveHistory({ ...state, pending: null, cursor: page.nextCursor });
  });

  // Reading older messages of one imported chat never waits behind a running
  // batch of native copies; it serializes only with other reads of that chat.
  const loadProjectImportHistory = (input: LoadProjectImportHistoryInput) =>
    imports.withLock(
      `history:${input.threadId}`,
      Effect.gen(function* () {
        const model = yield* options.orchestrationEngine.getReadModel();
        const thread = model.threads.find(
          (entry) => entry.id === input.threadId && !entry.deletedAt,
        );
        if (!thread)
          return yield* new ProjectImportError({
            message: "The imported conversation no longer exists.",
          });
        if (!(yield* options.repository.isCompleted(input.threadId)))
          return { nextCursor: null, messages: [] };
        if (input.cursor === undefined) {
          const initial = yield* options.repository.getHistory(input.threadId);
          return { nextCursor: initial?.cursor ? "1" : null, messages: [] };
        }
        const revision = Number(input.cursor);
        if (!Number.isSafeInteger(revision) || revision < 1 || String(revision) !== input.cursor) {
          return yield* new ProjectImportError({ message: "Invalid imported history cursor." });
        }
        let state = yield* options.repository.getHistory(input.threadId, revision);
        if (!state || !state.cursor)
          return yield* new ProjectImportError({
            message: "This imported history page is unavailable.",
          });
        if (!state.pending) {
          yield* ensureProviderEnabled(state.provider, options.serverSettings);
          const settings = yield* options.serverSettings.getSettings;
          const source = resolveProjectImportSources(settings, [state.provider], sourcePaths).find(
            (candidate) => candidate.instanceId === state!.providerInstanceId,
          );
          if (!source || !isScannableProjectImportSource(source))
            return yield* new ProjectImportError({
              message: "The source account is unavailable. Enable it to load older messages.",
            });
          const currentHome = yield* projectImportPromise(() =>
            resolveProjectImportSourceHome(source),
          );
          if (!workspaceRootsEqual(currentHome, state.sourceHome, { platform: process.platform })) {
            return yield* new ProjectImportError({
              message:
                "The source account's history location changed. Restore it to load older messages.",
            });
          }
          const page = yield* readHistory({
            ...state,
            codexImportHome,
            cursor: state.cursor,
            before: state.before ?? undefined,
            providerOptions: source.providerOptions,
            claudeEnvironment: source.claudeEnvironment,
          });
          if (page.nextCursor === state.cursor)
            return yield* new ProjectImportError({
              message: "The provider did not advance the history cursor.",
            });
          state = { ...state, pending: page };
          yield* options.repository.saveHistory(state);
        }
        // Cache display pages independently of live messages. Retrying the same
        // cursor returns the same page; it never appends history to an active turn.
        yield* saveOlderPageBoundary(state);
        return {
          nextCursor: state.pending!.nextCursor ? String(revision + 1) : null,
          messages: state.pending!.messages,
        };
      }),
    );

  const readKnownBindings = Effect.fn(function* (
    destinations: ReturnType<typeof makeProjectImportDestinations>,
  ) {
    const bindings = yield* options.repository.listNativeBindings();
    const known = new Map<string, { projectId: ProjectId; threadId: ThreadId }>();
    if (!bindings.length) return (_session: ResolvedImportSession) => undefined;
    // A session ID is local to its account store. Aliases of that store still
    // own the same sessions, but two separate profiles may reuse an ID.
    const settings = yield* options.serverSettings.getSettings;
    const accounts = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths);
    const aliases = new Map<string, string>();
    const sharedProviders = new Set(accounts.filter((a) => !a.isDefault).map((a) => a.provider));
    if (sharedProviders.size) {
      const stores = yield* projectImportPromise(() =>
        resolveProjectImportAccountStores(
          accounts.filter(
            (a) => sharedProviders.has(a.provider) && isScannableProjectImportSource(a),
          ),
        ),
      );
      for (const { source, home } of stores) {
        if (home) aliases.set(source.instanceId, importPathIdentity(home));
      }
    }
    const bindingKey = (provider: string, account: string, id: string) =>
      JSON.stringify([provider, aliases.get(account) ?? account, id]);
    for (const binding of bindings) {
      if (!IMPORT_PROVIDERS.some((provider) => provider === binding.provider)) continue;
      const destination = destinations.findThread(binding.threadId);
      if (!destination) continue;
      let cursor: unknown;
      try {
        cursor = JSON.parse(binding.cursor ?? "null");
      } catch {
        continue;
      }
      const externalId = nativeImportId(binding.provider as ProjectImportProvider, cursor);
      if (externalId)
        known.set(
          bindingKey(binding.provider, binding.providerInstanceId ?? binding.provider, externalId),
          destination,
        );
    }
    return (session: ResolvedImportSession) =>
      session.exportDir
        ? undefined
        : known.get(
            bindingKey(
              session.provider,
              session.providerInstanceId ?? session.provider,
              session.id,
            ),
          );
  });

  /**
   * Native conversations Synara itself created as import copies, keyed
   * `provider:nativeId`. The history ledger names each copy; an origin's own
   * binding names it before its first page was saved. Such a copy is Synara's
   * continuation, never an import candidate, so discovery hides it while the
   * original stays listed as imported. An import's original is never a copy.
   */
  const readImportCopies = Effect.fn(function* () {
    const origins = yield* options.repository.list();
    const copies = new Set(
      (yield* options.repository.listCopies()).map((copy) => `${copy.provider}:${copy.nativeId}`),
    );
    const bindings = new Map(
      (yield* options.repository.listNativeBindings()).map(
        (binding) => [binding.threadId as string, binding] as const,
      ),
    );
    for (const origin of origins) {
      const binding = bindings.get(origin.threadId);
      if (!binding || binding.provider !== origin.provider) continue;
      let cursor: unknown;
      try {
        cursor = JSON.parse(binding.cursor ?? "null");
      } catch {
        continue;
      }
      const nativeId = nativeImportId(origin.provider, cursor);
      if (nativeId) copies.add(`${origin.provider}:${nativeId}`);
    }
    for (const origin of origins) copies.delete(`${origin.provider}:${origin.externalId}`);
    return copies;
  });

  /** Which discovered sessions already have a live Synara copy, and where. */
  const readImportStatus = Effect.fn(function* () {
    const readModel = yield* options.orchestrationEngine.getReadModel();
    const destinations = makeProjectImportDestinations(readModel);
    const origins = new Map(
      (yield* options.repository.list()).flatMap((origin) => {
        const destination = destinations.findOrigin(origin);
        return destination ? [[destination.sourceKey, destination] as const] : [];
      }),
    );
    const known = yield* readKnownBindings(destinations);
    const statusOf = (session: ResolvedImportSession): ThreadId | null => {
      const origin = origins.get(session.key);
      if (origin) return origin.status === "completed" ? origin.threadId : null;
      return known(session)?.threadId ?? null;
    };
    return { readModel, statusOf };
  });

  const threadView =
    (
      accountLabels: ReadonlyMap<string, string>,
      statusOf: (session: ResolvedImportSession) => ThreadId | null,
    ) =>
    (session: ResolvedImportSession): ProjectImportThread => {
      const providerInstanceId = session.providerInstanceId ?? session.provider;
      const importedThreadId = statusOf(session);
      const accountLabel = accountLabels.get(providerInstanceId);
      return {
        key: session.key,
        provider: session.provider,
        providerInstanceId,
        ...(accountLabel !== undefined ? { accountLabel } : {}),
        externalId: session.id,
        title: session.title,
        cwd: session.cwd,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        archived: session.archived,
        alreadyImported: importedThreadId !== null,
        ...(importedThreadId !== null ? { importedThreadId } : {}),
      };
    };

  /**
   * Reads each account's store once. Accounts sharing a store are read through
   * the first (default) one; a disabled non-default account is listed unread.
   */
  const readSources = Effect.fn(function* (
    sources: ReadonlyArray<ProjectImportSource>,
    read: (source: ProjectImportSource) => Promise<NativeProjectImportCatalog>,
  ) {
    const homes = yield* Effect.forEach(
      sources,
      (source) =>
        projectImportPromise(async () => {
          try {
            return { home: await resolveProjectImportSourceHome(source), error: null };
          } catch (error) {
            return { home: null, error: errorMessage(error) };
          }
        }),
      { concurrency: 2 },
    );
    const owners = new Map<string, ProjectImportSource>();
    const planned = sources.map((source, index) => {
      const { home, error } = homes[index]!;
      const identity = home === null ? null : `${source.provider}:${importPathIdentity(home)}`;
      const owner = identity === null ? undefined : owners.get(identity);
      const scannable = isScannableProjectImportSource(source);
      if (identity !== null && owner === undefined && scannable) owners.set(identity, source);
      return { source, home, error, sharedOwner: owner ?? null, read: scannable && !owner };
    });
    return yield* Effect.forEach(
      planned,
      (entry) =>
        projectImportPromise(async (): Promise<SourceResult> => {
          const result = {
            source: entry.source,
            home: entry.home,
            sharedOwner: entry.sharedOwner,
          };
          if (!entry.read || entry.error !== null)
            return { ...result, catalog: null, error: entry.read ? entry.error : null };
          try {
            return { ...result, catalog: await read(entry.source), error: null };
          } catch (error) {
            return { ...result, catalog: null, error: errorMessage(error) };
          }
        }),
      { concurrency: 2 },
    );
  });

  const scanSources = Effect.fn(function* (providers: ReadonlyArray<ProjectImportProvider>) {
    const { settings, revision } = yield* options.serverSettings.getSnapshot;
    const importSources = resolveProjectImportSources(settings, providers, sourcePaths);
    const results = withoutImportCopies(
      yield* readSources(importSources, (source) =>
        discover(source.provider, source, { limit: PROJECT_IMPORT_SOURCE_SESSION_LIMIT }),
      ),
      yield* readImportCopies(),
    );
    const readModel = yield* options.orchestrationEngine.getReadModel();
    const candidates = yield* projectImportPromise(() =>
      buildProjectImportCatalog(
        results.flatMap((result) =>
          result.catalog
            ? [
                {
                  provider: result.source.provider,
                  providerInstanceId: result.source.instanceId,
                  catalog: result.catalog,
                },
              ]
            : [],
        ),
        readModel.projects,
      ),
    );
    const scannedAt = now();
    for (const [key, value] of projects) if (value.expiresAt < scannedAt) projects.delete(key);
    for (const [key, value] of sessions) if (value.expiresAt < scannedAt) sessions.delete(key);
    const expiresAt = scannedAt + CATALOG_TTL_MS;
    for (const project of candidates) {
      projects.set(project.key, { project, expiresAt, revision });
      for (const session of project.threads)
        sessions.set(session.key, { session, projectKey: project.key, expiresAt });
    }
    latestScan = {
      revision,
      providers,
      projects: candidates,
      failures: results.filter((result) => result.error !== null),
      expiresAt,
    };
    return { candidates, results, importSources };
  });

  const listProjectImports = Effect.fn(function* (input: ListProjectImportsInput) {
    const providers = [...new Set(input.providers)];
    const { candidates, results, importSources } = yield* scanSources(providers);
    const { statusOf } = yield* readImportStatus();
    const toThread = threadView(accountLabelsOf(importSources), statusOf);
    const nowMs = now();
    const perAccount = new Map<string, { sessions: number; projects: Set<string> }>();
    const enabledAccounts = new Set(
      importSources.filter((source) => source.enabled).map((source) => source.instanceId),
    );
    const projectViews = candidates.map((project) => {
      const threads = project.threads.map(toThread);
      for (const thread of threads) {
        const account = perAccount.get(thread.providerInstanceId) ?? {
          sessions: 0,
          projects: new Set<string>(),
        };
        account.sessions += 1;
        account.projects.add(project.key);
        perAccount.set(thread.providerInstanceId, account);
      }
      const importedCount = threads.filter((thread) => thread.alreadyImported).length;
      const pending = new Map<
        ProjectImportThread["providerInstanceId"],
        { active: number; archived: number }
      >();
      for (const thread of threads) {
        if (thread.alreadyImported) continue;
        const counts = pending.get(thread.providerInstanceId) ?? { active: 0, archived: 0 };
        if (thread.archived) counts.archived += 1;
        else counts.active += 1;
        pending.set(thread.providerInstanceId, counts);
      }
      const summary = {
        lastActiveAt: project.lastActiveAt,
        threadCount: threads.length,
        importedCount,
      };
      return {
        key: project.key,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        directoryExists: project.directoryExists,
        ...(project.threads.some((thread) => thread.unassigned) ? { emptyWorkspace: true } : {}),
        existingProjectId: project.existingProjectId,
        providers: project.providers,
        threads: input.threadLimit === undefined ? threads : threads.slice(0, input.threadLimit),
        lastActiveAt: project.lastActiveAt,
        threadCount: threads.length,
        archivedCount: threads.filter((thread) => thread.archived).length,
        importedCount,
        pendingByAccount: [...pending].map(([providerInstanceId, { active, archived }]) => ({
          providerInstanceId,
          active,
          archived,
        })),
        worktreeCount: project.worktreeCount,
        // The default queue (including onboarding) excludes archived chats and disabled accounts.
        recommended:
          isRecommendedProjectImport(summary, nowMs) &&
          [...pending].some(
            ([account, counts]) => enabledAccounts.has(account) && counts.active > 0,
          ),
        suggestedWorkspaceRoot: project.suggestedWorkspaceRoot,
      };
    });
    const storeMembers = new Map<string, ProjectImportSource[]>();
    for (const result of results) {
      if (result.home === null) continue;
      const identity = `${result.source.provider}:${importPathIdentity(result.home)}`;
      storeMembers.set(identity, [...(storeMembers.get(identity) ?? []), result.source]);
    }
    return {
      projects: projectViews,
      sources: results.map((result) => {
        const { source } = result;
        const account = perAccount.get(source.instanceId);
        const members =
          result.home === null
            ? []
            : (storeMembers.get(`${source.provider}:${importPathIdentity(result.home)}`) ?? []);
        return {
          provider: source.provider,
          providerInstanceId: source.instanceId,
          ...(source.accountLabel !== undefined ? { accountLabel: source.accountLabel } : {}),
          sourceHome: displayHome(
            result.home ?? source.claudeConfigDir ?? source.codexHomePath ?? "",
          ),
          enabled: source.enabled,
          sessionCount: account?.sessions ?? 0,
          projectCount: account?.projects.size ?? 0,
          sharedWith: members
            .filter((member) => member.instanceId !== source.instanceId)
            .map((member) => member.displayName),
          truncated: result.catalog?.truncated === true,
          error: result.catalog?.skippedFile
            ? `Could not import ${result.catalog.skippedFile}.`
            : result.error,
          destinations: projectImportDestinations(results, source.instanceId).map(destinationView),
        };
      }),
    } satisfies ListProjectImportsResult;
  });

  /** The cached project, rescanning the last provider selection once when it expired. */
  const cachedProject = Effect.fn(function* (projectKey: string) {
    const entry = projects.get(projectKey);
    const { revision } = yield* options.serverSettings.getSnapshot;
    if (entry && entry.expiresAt >= now() && entry.revision === revision) return entry.project;
    const scan = yield* scanSources(latestScan?.providers ?? IMPORT_PROVIDERS);
    return scan.candidates.find((project) => project.key === projectKey);
  });

  const listProjectImportThreads = Effect.fn(function* (input: ListProjectImportThreadsInput) {
    const project = yield* cachedProject(input.projectKey);
    if (!project)
      return yield* new ProjectImportError({
        message: "This project is no longer in the local history. Refresh the list.",
      });
    const archived = input.archived ?? "include";
    const page = pageProjectImportThreads(
      project.threads.filter((thread) =>
        archived === "include" ? true : archived === "only" ? thread.archived : !thread.archived,
      ),
      { cursor: input.cursor, limit: input.limit ?? PROJECT_IMPORT_THREAD_PREVIEW_LIMIT },
    );
    if (!page)
      return yield* new ProjectImportError({ message: "Invalid conversation page cursor." });
    const settings = yield* options.serverSettings.getSettings;
    const { statusOf } = yield* readImportStatus();
    const toThread = threadView(
      accountLabelsOf(resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths)),
      statusOf,
    );
    return {
      threads: page.items.map(toThread),
      nextCursor: page.nextCursor,
    } satisfies ListProjectImportThreadsResult;
  });

  /**
   * Finds one native ID across the given accounts. Codex accounts are always
   * consulted for their declared project roots, so the conversation lands in
   * the same project a full catalog would put it in.
   */
  const lookupSession = Effect.fn(function* (
    externalId: string,
    accounts: ReadonlyArray<ProjectImportSource>,
  ) {
    const settings = yield* options.serverSettings.getSettings;
    const allSources = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths);
    const selected = new Set(accounts.map((source) => source.instanceId));
    const consulted = allSources.filter(
      (source) => selected.has(source.instanceId) || source.provider === "codex",
    );
    const results = withoutImportCopies(
      yield* readSources(consulted, (source) => lookup(source.provider, source, externalId)),
      yield* readImportCopies(),
    );
    const readModel = yield* options.orchestrationEngine.getReadModel();
    const candidates = yield* projectImportPromise(() =>
      buildProjectImportCatalog(
        results.flatMap((result) =>
          result.catalog
            ? [
                {
                  provider: result.source.provider,
                  providerInstanceId: result.source.instanceId,
                  catalog: selected.has(result.source.instanceId)
                    ? result.catalog
                    : { ...result.catalog, sessions: [] },
                },
              ]
            : [],
        ),
        readModel.projects,
      ),
    );
    const order = new Map(consulted.map((source, index) => [source.instanceId as string, index]));
    const matches = candidates
      .flatMap((project) =>
        project.threads
          .filter((session) => session.id === externalId)
          .map((session) => ({ project, session })),
      )
      .toSorted(
        (left, right) =>
          (order.get(left.session.providerInstanceId ?? left.session.provider) ?? 0) -
          (order.get(right.session.providerInstanceId ?? right.session.provider) ?? 0),
      );
    return {
      matches,
      failures: results.filter(
        (result) => result.error !== null && selected.has(result.source.instanceId),
      ),
      allSources,
    };
  });

  const findProjectImportSessions = Effect.fn(function* (input: FindProjectImportSessionsInput) {
    const limit = input.limit ?? PROJECT_IMPORT_THREAD_PREVIEW_LIMIT;
    const query = parseProjectImportQuery(input.query);
    let matches: ReadonlyArray<{ project: ResolvedImportProject; session: ResolvedImportSession }>;
    let failures: ReadonlyArray<SourceResult>;
    let sources: ReadonlyArray<ProjectImportSource>;
    if (query.kind === "recent" || query.kind === "title") {
      // Account enablement and store locations can change while the picker is open.
      const { revision } = yield* options.serverSettings.getSnapshot;
      const scan =
        latestScan &&
        latestScan.revision === revision &&
        latestScan.expiresAt >= now() &&
        IMPORT_PROVIDERS.every((provider) => latestScan!.providers.includes(provider))
          ? latestScan
          : undefined;
      let candidates = scan?.projects;
      failures = scan?.failures ?? [];
      if (!candidates) {
        const scanned = yield* scanSources(IMPORT_PROVIDERS);
        candidates = scanned.candidates;
        failures = scanned.results.filter((result) => result.error !== null);
      }
      const needle = query.kind === "title" ? query.text.toLocaleLowerCase() : "";
      matches = candidates
        .flatMap((project) =>
          project.threads
            .filter(
              (session) =>
                !needle ||
                session.id === input.query.trim() ||
                session.title.toLocaleLowerCase().includes(needle),
            )
            .map((session) => ({ project, session })),
        )
        .toSorted((left, right) => compareImportThreads(left.session, right.session))
        .slice(0, limit);
      const settings = yield* options.serverSettings.getSettings;
      sources = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths);
    } else {
      const settings = yield* options.serverSettings.getSettings;
      const scannable = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths).filter(
        isScannableProjectImportSource,
      );
      let accounts = query.provider
        ? scannable.filter((account) => account.provider === query.provider)
        : scannable;
      if (query.kind === "path") {
        // A transcript inside a known store is looked up in that store only.
        const physical = yield* projectImportPromise(() =>
          canonicalImportPath(expandImportRoot(query.path)),
        );
        const homes = yield* Effect.forEach(accounts, (source) =>
          projectImportPromise(() => resolveProjectImportSourceHome(source).catch(() => null)),
        );
        const containing = accounts.filter((_, index) => {
          const home = homes[index];
          return (
            home !== null &&
            home !== undefined &&
            isWorkspaceRootWithin(physical, home, { platform: process.platform })
          );
        });
        if (containing.length > 0) accounts = containing;
      }
      const found = yield* lookupSession(query.id, accounts);
      matches = found.matches.slice(0, limit);
      failures = found.failures;
      sources = found.allSources;
    }
    const { statusOf } = yield* readImportStatus();
    const toThread = threadView(accountLabelsOf(sources), statusOf);
    const stores =
      matches.length > 0
        ? yield* projectImportPromise(() => resolveProjectImportAccountStores(sources))
        : [];
    const hits = yield* Effect.forEach(matches, ({ project, session }) =>
      projectImportPromise(async (): Promise<ProjectImportSessionHit> => {
        const thread = toThread(session);
        return {
          thread,
          sourceHome: displayHome(session.sourceHome),
          project: {
            key: project.key,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            directoryExists: project.directoryExists,
            ...(project.threads.some((thread) => thread.unassigned)
              ? { emptyWorkspace: true }
              : {}),
            existingProjectId: project.existingProjectId,
          },
          location: await projectImportLocation(session.cwd, project.workspaceRoot),
          destinations: projectImportDestinations(stores, thread.providerInstanceId).map(
            destinationView,
          ),
        };
      }),
    );
    return {
      kind: query.kind,
      hits,
      failedSources: failures.map((failure) => ({
        provider: failure.source.provider,
        providerInstanceId: failure.source.instanceId,
        ...(failure.source.accountLabel !== undefined
          ? { accountLabel: failure.source.accountLabel }
          : {}),
        error: failure.error ?? "",
      })),
    } satisfies FindProjectImportSessionsResult;
  });

  /** The import account behind a session, refusing disabled or removed accounts by name. */
  const requireImportAccount = Effect.fn(function* (
    provider: ProjectImportProvider,
    providerInstanceId: string,
  ) {
    const settings = yield* options.serverSettings.getSettings;
    const account = resolveProjectImportSources(settings, [provider], sourcePaths).find(
      (candidate) => candidate.instanceId === providerInstanceId,
    );
    if (!account)
      return yield* new ProjectImportError({
        message: "The account this conversation was found in no longer exists. Refresh the list.",
      });
    if (!isScannableProjectImportSource(account))
      return yield* new ProjectImportError({
        message: `The ${account.displayName} account is disabled in Settings. Enable it to import this conversation.`,
      });
    return account;
  });

  /**
   * The account the copy continues with. An interrupted import keeps the account
   * its first attempt chose: the native copy's binding names it once the copy
   * exists, the reserved conversation's model selection before that.
   */
  const resolveImportDestination = Effect.fn(function* (input: {
    readonly source: ProjectImportSource;
    readonly requested: ProviderInstanceId | undefined;
    readonly origin: ProjectImportOrigin | undefined;
    readonly model: OrchestrationReadModel;
  }) {
    const provider = input.source.provider;
    let chosen: string | undefined;
    if (input.origin) {
      const threadId = input.origin.threadId;
      const binding = yield* options.repository.findNativeBinding(threadId);
      if (binding?.provider === provider) chosen = binding.providerInstanceId ?? provider;
      else {
        const selection = input.model.threads.find(
          (entry) => entry.id === threadId,
        )?.modelSelection;
        if (selection?.provider === provider) chosen = selection.instanceId ?? provider;
      }
    }
    const destinationId = chosen ?? input.requested ?? input.source.instanceId;
    if (destinationId === input.source.instanceId) return input.source;
    const settings = yield* options.serverSettings.getSettings;
    const destination = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths).find(
      (candidate) => candidate.instanceId === destinationId,
    );
    if (!destination)
      return yield* new ProjectImportError({
        message: "The account chosen to continue this conversation no longer exists.",
      });
    if (destination.provider !== provider)
      return yield* new ProjectImportError({
        message: `A ${PROVIDER_DISPLAY_NAMES[provider]} conversation can only continue with a ${PROVIDER_DISPLAY_NAMES[provider]} account.`,
      });
    if (!destination.enabled)
      return yield* new ProjectImportError({
        message: `The ${destination.displayName} account is disabled in Settings. Enable it to continue this conversation there.`,
      });
    const stores = yield* projectImportPromise(() =>
      resolveProjectImportAccountStores([input.source, destination]),
    );
    if (
      !projectImportDestinations(stores, input.source.instanceId).some(
        (candidate) => candidate.instanceId === destination.instanceId,
      )
    ) {
      const [sourceStore, destinationStore] = stores;
      return yield* new ProjectImportError({
        message:
          provider === "codex" && sourceStore?.home && destinationStore?.home
            ? `A Codex conversation can only continue with an account that reads the same history. ${input.source.displayName} reads ${displayHome(sourceStore.home)}, ${destination.displayName} reads ${displayHome(destinationStore.home)}.`
            : `The history of the ${destination.displayName} account could not be read.`,
      });
    }
    return destination;
  });

  /**
   * The project and conversation an import names. A cold or expired catalog is
   * re-resolved from the session reference (one lookup) or, for a bare project
   * link, one rescan, instead of asking the user to refresh.
   */
  const resolveImportSelection = Effect.fn(function* (input: ImportProjectInput) {
    const fresh = <T extends { readonly expiresAt: number }>(entry: T | undefined) =>
      entry && entry.expiresAt >= now() ? entry : undefined;
    let project = fresh(projects.get(input.projectKey))?.project;
    let selected = input.threadKey ? fresh(sessions.get(input.threadKey)) : undefined;
    if (selected && input.session && !sessionMatchesRef(selected.session, input.session)) {
      return yield* new ProjectImportError({
        message: "The conversation reference does not match the selected conversation.",
      });
    }
    if (input.threadKey && (!project || !selected)) {
      if (input.session) {
        const account = yield* requireImportAccount(
          input.session.provider,
          input.session.providerInstanceId,
        );
        const found = yield* lookupSession(input.session.externalId, [account]);
        if (found.failures.length > 0)
          return yield* new ProjectImportError({
            message: found.failures[0]!.error ?? "The conversation could not be read.",
          });
        const match = found.matches.find(({ session }) =>
          sessionMatchesRef(session, input.session!),
        );
        if (!match)
          return yield* new ProjectImportError({
            message: `This conversation is no longer in ${account.displayName}'s history.`,
          });
        if (match.session.key !== input.threadKey)
          return yield* new ProjectImportError({
            message: "This conversation's history location changed. Refresh the list.",
          });
        if (match.project.key !== input.projectKey)
          return yield* new ProjectImportError({
            message: `This conversation now belongs to ${match.project.workspaceRoot}. Refresh the list.`,
          });
        project = match.project;
        selected = { session: match.session, projectKey: match.project.key, expiresAt: now() };
      } else {
        yield* scanSources(latestScan?.providers ?? IMPORT_PROVIDERS);
        project = fresh(projects.get(input.projectKey))?.project;
        selected = fresh(sessions.get(input.threadKey));
      }
    }
    if (!input.threadKey && !project) project = yield* cachedProject(input.projectKey);
    if (!project)
      return yield* new ProjectImportError({
        message: "This project is no longer in the local history. Refresh the list.",
      });
    if (input.threadKey && (!selected || selected.projectKey !== input.projectKey))
      return yield* new ProjectImportError({
        message: "This conversation is no longer in the project preview. Refresh the list.",
      });
    return { project, session: selected?.session };
  });

  /**
   * An explicit destination for one conversation. It must contain the
   * conversation's working directory (or its worktree's original location), or
   * be the folder the user relinked to.
   */
  const resolveExplicitDestination = Effect.fn(function* (input: {
    readonly input: ImportProjectInput;
    readonly model: OrchestrationReadModel;
    readonly source: ResolvedImportSession | undefined;
  }) {
    const projectId = input.input.projectId;
    if (projectId === undefined) return undefined;
    if (!input.source)
      return yield* new ProjectImportError({
        message: "Choose a conversation to import into an existing project.",
      });
    const source = input.source;
    const project: ReadModelProject | undefined = input.model.projects.find(
      (entry) =>
        entry.id === projectId &&
        entry.deletedAt === null &&
        (entry.kind ?? "project") === "project",
    );
    if (!project)
      return yield* new ProjectImportError({ message: "The selected project no longer exists." });
    const platform = { platform: process.platform };
    const projectRoot = yield* projectImportPromise(() =>
      canonicalImportPath(project.workspaceRoot),
    );
    const relinked = input.input.workspaceRoot?.trim();
    if (relinked) {
      const chosen = yield* projectImportPromise(() =>
        canonicalImportPath(expandImportRoot(relinked)),
      );
      if (!workspaceRootsEqual(chosen, projectRoot, platform))
        return yield* new ProjectImportError({
          message: `The chosen folder is not the folder of ${project.title} (${project.workspaceRoot}).`,
        });
      return { project, containsSource: false };
    }
    const containsSource = yield* projectImportPromise(async () => {
      const physical = await canonicalImportPath(source.cwd);
      if (isWorkspaceRootWithin(physical, projectRoot, platform)) return true;
      const git = await findImportGitWorkspace(physical).catch(() => null);
      return git?.worktree
        ? isWorkspaceRootWithin(
            nodePath.join(git.root, nodePath.relative(git.worktree, physical)),
            projectRoot,
            platform,
          )
        : false;
    });
    if (!containsSource)
      return yield* new ProjectImportError({
        message: `This conversation ran in ${source.cwd}, outside ${project.workspaceRoot}. Choose a project whose folder contains it.`,
      });
    return { project, containsSource: true };
  });

  const importProject = (input: ImportProjectInput) =>
    imports.withLock(
      "imports",
      Effect.gen(function* () {
        const selection = yield* resolveImportSelection(input);
        const source = selection.session;
        let model = yield* options.orchestrationEngine.getReadModel();
        const destinations = makeProjectImportDestinations(model);
        const storedOrigin = source ? yield* options.repository.find(source.key) : undefined;
        let origin = destinations.findOrigin(storedOrigin);
        if (origin?.status === "completed")
          return {
            projectId: origin.projectId,
            threadId: origin.threadId,
            status: "already-present",
          } satisfies ImportProjectResult;
        if (source && !origin) {
          const known = (yield* readKnownBindings(destinations))(source);
          if (known) return { ...known, status: "already-present" } satisfies ImportProjectResult;
        }
        let saved = origin ? yield* options.repository.getHistory(origin.threadId) : undefined;
        let importSource: ProjectImportSource | undefined;
        let continuationAccount: ProjectImportSource | undefined;
        if (source) {
          yield* ensureProviderEnabled(source.provider, options.serverSettings);
          importSource = yield* requireImportAccount(
            source.provider,
            source.providerInstanceId ?? source.provider,
          );
          const resolvedSource = importSource;
          const currentHome = yield* projectImportPromise(() =>
            source.exportDir && resolvedSource.exportDir
              ? canonicalImportPath(resolvedSource.exportDir)
              : resolveProjectImportSourceHome(resolvedSource),
          );
          if (
            !workspaceRootsEqual(currentHome, source.sourceHome, { platform: process.platform }) &&
            !options.discover
          ) {
            return yield* new ProjectImportError({
              message: "The provider's storage location changed. Refresh the project list.",
            });
          }
          continuationAccount = yield* resolveImportDestination({
            source: importSource,
            requested: saved?.providerInstanceId ?? input.destinationProviderInstanceId,
            origin,
            model,
          });
        }
        const destination = yield* resolveExplicitDestination({
          input,
          model,
          source,
        });
        const rawRoot =
          destination?.project.workspaceRoot ??
          (input.workspaceRoot?.trim() || selection.project.workspaceRoot);
        const expandedRoot = expandImportRoot(rawRoot);
        if (!nodePath.isAbsolute(expandedRoot))
          return yield* new ProjectImportError({
            message: "Choose an absolute project folder path.",
          });
        const workspaceRoot = yield* projectImportPromise(() => canonicalImportPath(expandedRoot));
        if (source?.unassigned && importSource && !input.workspaceRoot && !destination) {
          const folder = unassignedRoot(importSource);
          if (workspaceRoot !== folder)
            return yield* new ProjectImportError({
              message: "The import workspace changed. Refresh and retry.",
            });
          yield* projectImportPromise(async () => {
            for (const dir of [
              nodePath.dirname(nodePath.dirname(folder)),
              nodePath.dirname(folder),
              folder,
            ]) {
              if ((await canonicalImportPath(dir)) !== dir)
                throw new Error("Invalid import workspace.");
              ensurePrivateDirectorySync(dir);
            }
          });
        }
        const directoryExists = yield* projectImportPromise(() =>
          importDirectoryExists(workspaceRoot),
        );
        if (input.workspaceRoot && !directoryExists)
          return yield* new ProjectImportError({
            message: "The selected project folder does not exist.",
          });
        const reservedProjectId = origin?.projectId;
        const findExistingProject = () =>
          projectImportPromise(async () => {
            for (const entry of model.projects) {
              if ((entry.kind ?? "project") !== "project" || entry.deletedAt !== null) continue;
              const root = await availableImportEntry(() =>
                canonicalImportPath(entry.workspaceRoot),
              );
              if (root && workspaceRootsEqual(root, workspaceRoot, { platform: process.platform }))
                return entry;
            }
            return undefined;
          });
        let project = reservedProjectId
          ? model.projects.find(
              (entry) => entry.id === reservedProjectId && entry.deletedAt === null,
            )
          : (destination?.project ?? (yield* findExistingProject()));
        if (origin && !project)
          return yield* new ProjectImportError({
            message: "The destination project was removed while this import was pending.",
          });
        if (origin && project) {
          const reservedWorkspaceRoot = project.workspaceRoot;
          const reservedRoot = yield* projectImportPromise(() =>
            canonicalImportPath(reservedWorkspaceRoot),
          );
          if (!workspaceRootsEqual(reservedRoot, workspaceRoot, { platform: process.platform }))
            return yield* new ProjectImportError({
              message: `This interrupted import keeps its original destination. Retry using ${project.workspaceRoot}.`,
            });
        }
        // Transcript imports never start or resume the provider.
        const provider = source?.provider;
        const sync = saved ? saved.sync === true : !origin && input.sync === true;
        const canCopyNative = !sync && (provider === "codex" || provider === "claudeAgent");
        const transcriptFile =
          saved?.transcriptFile ??
          (provider === "codex" && sync && source?.rolloutPath
            ? nodePath.relative(source.sourceHome, source.rolloutPath)
            : source?.transcriptFile);
        if (provider === "codex" && sync && !transcriptFile)
          return yield* new ProjectImportError({
            message: "This Codex thread has no local rollout.",
          });
        if (
          canCopyNative &&
          (!options.providerService.importExternalThread ||
            !options.providerService.stopRuntimeSession)
        ) {
          return yield* new ProjectImportError({
            message: "Native conversation copying is unavailable.",
          });
        }
        // Validate a new transcript before creating durable project or thread rows.
        const plannedId = origin?.threadId ?? ThreadId.makeUnsafe(crypto.randomUUID());
        const preparedPage =
          source && !origin && !canCopyNative
            ? yield* readHistory({
                sync,
                transcriptFile,
                unassigned: source.unassigned,
                provider: source.provider,
                threadId: plannedId,
                nativeId: source.id,
                sourceHome: source.sourceHome,
                sourceCwd: source.provider === "claudeAgent" ? source.cwd : source.physicalCwd,
                sourceCreatedAt: source.createdAt,
                claudeEnvironment: importSource?.claudeEnvironment,
              })
            : undefined;
        if (preparedPage && !preparedPage.messages.length)
          return yield* new ProjectImportError({
            message: "No visible messages were found in this conversation.",
          });
        if (!project) {
          const projectId = ProjectId.makeUnsafe(crypto.randomUUID());
          const createResult = yield* Effect.result(
            options.orchestrationEngine.dispatch({
              type: "project.create",
              commandId: CommandId.makeUnsafe(crypto.randomUUID()),
              projectId,
              title: selection.project.title,
              workspaceRoot,
              kind: "project",
              defaultModelSelection: null,
              preserveExistingProject: true,
              ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
              createdAt: new Date().toISOString(),
            }),
          );
          model = yield* options.orchestrationEngine.getReadModel();
          project = model.projects.find((entry) => entry.id === projectId);
          if (createResult._tag === "Failure") {
            project = yield* findExistingProject();
            if (!project) return yield* Effect.fail(createResult.failure);
          }
          if (!project)
            return yield* new ProjectImportError({
              message: "The imported project could not be loaded.",
            });
        }
        if (!source || !provider)
          return {
            projectId: project.id,
            threadId: null,
            status: "project-linked",
          } satisfies ImportProjectResult;
        const createdAt = new Date().toISOString();
        if (!origin) {
          origin = {
            sourceKey: source.key,
            provider: source.provider,
            sourceHome: source.sourceHome,
            externalId: source.id,
            projectId: project.id,
            threadId: plannedId,
            status: "pending",
            createdAt,
          } satisfies ProjectImportOrigin;
          if (preparedPage) {
            saved = {
              threadId: plannedId,
              provider,
              providerInstanceId: continuationAccount!.instanceId,
              sourceInstanceId: importSource!.instanceId,
              sync,
              ...(transcriptFile ? { transcriptFile } : {}),
              nativeId: source.id,
              sourceHome: source.sourceHome,
              sourceCwd: source.provider === "claudeAgent" ? source.cwd : source.physicalCwd,
              sourceCreatedAt: source.createdAt,
              cursor: null,
              before: null,
              revision: 0,
              pending: preparedPage,
            };
          }
          const reserved = yield* options.repository.reserve(origin, storedOrigin?.threadId, saved);
          if (!reserved)
            return yield* new ProjectImportError({
              message: "The import destination changed. Refresh the project list and retry.",
            });
        }
        const threadId = origin.threadId;
        const existingThread = model.threads.find((entry) => entry.id === threadId);
        if (existingThread?.deletedAt)
          return yield* new ProjectImportError({
            message: "The import destination was removed. Retry to create a new conversation copy.",
          });
        const sourceAccount = importSource!;
        const copyAccount = continuationAccount!;
        const accountInstance = copyAccount.isDefault ? {} : { instanceId: copyAccount.instanceId };
        const projectDefault = project.defaultModelSelection;
        // The copy continues with one account, so only that account's default applies.
        if ((provider === "pi" || provider === "omp") && !source.exportModel) {
          return yield* new ProjectImportError({ message: "This export needs a model name." });
        }
        const modelSelection: ModelSelection =
          projectDefault?.provider === source.provider &&
          (projectDefault.instanceId ?? projectDefault.provider) === copyAccount.instanceId
            ? projectDefault
            : ({
                provider: source.provider,
                ...accountInstance,
                model:
                  source.provider === "pi" || source.provider === "omp"
                    ? source.exportModel
                    : DEFAULT_MODEL_BY_PROVIDER[source.provider],
              } as ModelSelection);
        // A Claude copy made for another account is forked in the source store and
        // then moved, under the same project folder name, into that account's store.
        const movesCopy =
          canCopyNative &&
          source.provider === "claudeAgent" &&
          copyAccount.instanceId !== sourceAccount.instanceId;
        // The store the copy lives in once imported; history paging reads it there.
        const copyHome =
          !canCopyNative || copyAccount.instanceId === sourceAccount.instanceId
            ? source.sourceHome
            : yield* projectImportPromise(() => resolveProjectImportSourceHome(copyAccount));
        const sourceDirectoryExists = yield* projectImportPromise(() =>
          importDirectoryExists(source.cwd),
        );
        const sourceWorkingDirectory = sourceDirectoryExists
          ? yield* projectImportPromise(() => canonicalImportPath(source.cwd))
          : null;
        const workspace = sourceWorkingDirectory
          ? yield* projectImportPromise(() => findImportGitWorkspace(sourceWorkingDirectory))
          : null;
        // A chosen project that contains the conversation is not a relink: the
        // conversation keeps its own working directory inside that folder.
        const relinkedWorkspace =
          !destination?.containsSource &&
          !workspaceRootsEqual(workspaceRoot, selection.project.workspaceRoot, {
            platform: process.platform,
          });
        const originalWorkingDirectory =
          workspace?.worktree && sourceWorkingDirectory
            ? nodePath.join(
                workspace.root,
                nodePath.relative(workspace.worktree, sourceWorkingDirectory),
              )
            : sourceWorkingDirectory;
        const worktreePath =
          !relinkedWorkspace &&
          workspace?.worktree &&
          originalWorkingDirectory &&
          isWorkspaceRootWithin(originalWorkingDirectory, workspaceRoot, {
            platform: process.platform,
          })
            ? workspace.worktree
            : null;
        const workingDirectory =
          !relinkedWorkspace &&
          sourceWorkingDirectory &&
          (worktreePath ||
            isWorkspaceRootWithin(sourceWorkingDirectory, workspaceRoot, {
              platform: process.platform,
            }))
            ? sourceWorkingDirectory
            : null;
        if (!existingThread) {
          yield* options.orchestrationEngine.dispatch({
            type: "thread.create",
            commandId: CommandId.makeUnsafe(`project-import:${threadId}:create`),
            threadId,
            projectId: project.id,
            title: source.title,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            envMode: worktreePath ? "worktree" : "local",
            branch: null,
            worktreePath,
            ...(workingDirectory ? { workingDirectory } : {}),
            createdAt: source.createdAt,
          });
        }
        // Always name the provider: an explicit (possibly empty) entry marks the
        // launch options as authoritative for the copied continuation. A Claude
        // copy resumes only when these equal its first turn's launch options, so
        // they are built like a turn builds them: app-wide Claude settings (such
        // as the `claude` executable), then the account's own.
        const providerOptions: ProviderStartOptions =
          source.provider === "codex"
            ? { codex: copyAccount.providerOptions?.codex ?? {} }
            : source.provider !== "claudeAgent"
              ? (copyAccount.providerOptions ?? {})
              : {
                  claudeAgent:
                    mergeProviderStartOptions(
                      providerStartOptionsFromServerSettings(
                        yield* options.serverSettings.getSettings,
                      ),
                      copyAccount.providerOptions,
                    )?.claudeAgent ?? {},
                };
        const runtimeCwd = workingDirectory ?? (directoryExists ? workspaceRoot : undefined);
        // The ledger and native binding survive failures. Retrying the same origin
        // resumes this frozen copy, while deterministic command IDs prevent replay.
        const importHistory = Effect.gen(function* () {
          const copied = canCopyNative
            ? yield* options.providerService.importExternalThread!({
                threadId,
                provider,
                externalThreadId: source.id,
                sourceCwd: source.cwd,
                ...(source.provider === "codex" && source.rolloutPath
                  ? {
                      codexImportSource: {
                        home: source.sourceHome,
                        rolloutPath: source.rolloutPath,
                      },
                    }
                  : {}),
                ...(runtimeCwd ? { cwd: runtimeCwd } : {}),
                modelSelection,
                runtimeMode: "approval-required",
                providerOptions,
                ...(movesCopy ? { sourceProviderInstanceId: sourceAccount.instanceId } : {}),
              })
            : null;
          const nativeId = copied
            ? nativeImportId(source.provider, copied.resumeCursor)
            : source.id;
          if (!nativeId || (canCopyNative && nativeId === source.id))
            return yield* new ProjectImportError({
              message: "The provider did not create an independent conversation copy.",
            });
          const stateDir = options.stateDir;
          if (canCopyNative && source.provider === "claudeAgent" && stateDir) {
            yield* projectImportPromise(() =>
              publishPreparedClaudeImportCopy({
                stateDir,
                threadId,
                sourceConfigDir: claudeStoreOf(sourceAccount),
                sourceSessionId: source.id,
                sessionId: nativeId,
              }),
            ).pipe(Effect.uninterruptible);
          }
          // The binding already names the copy, so discovery hides it in either
          // store, and a retry finishes an interrupted move instead of copying again.
          if (movesCopy) {
            yield* projectImportPromise(() =>
              relocateClaudeCopy({
                sessionId: nativeId,
                fromConfigDir: claudeStoreOf(sourceAccount),
                toConfigDir: claudeStoreOf(copyAccount),
              }),
            );
          }
          let history = saved;
          if (history?.nativeId !== undefined && history.nativeId !== nativeId) {
            return yield* new ProjectImportError({
              message: "The imported native copy changed unexpectedly.",
            });
          }
          if (!history) {
            const historyInput = {
              sync,
              transcriptFile,
              provider: source.provider,
              threadId,
              nativeId,
              codexImportHome,
              codexImportGeneration: copied?.codexImportGeneration,
              sourceHome: copyHome,
              sourceCwd: source.cwd,
              sourceCreatedAt: source.createdAt,
              providerOptions,
              providerInstanceId: copyAccount.instanceId,
              ...((sync ? sourceAccount : copyAccount).claudeEnvironment
                ? { claudeEnvironment: (sync ? sourceAccount : copyAccount).claudeEnvironment }
                : {}),
              ...(runtimeCwd ? { cwd: runtimeCwd } : {}),
            };
            let page = yield* readHistory(historyInput);
            const legacyMessages = yield* options.repository.getLegacyMessages(threadId);
            if (legacyMessages.length > 0) {
              // Finish the old oldest-first import in its original live transcript.
              // Mixing its persisted prefix with read-only older pages duplicates
              // rows and can overwrite full text with Codex summary text.
              const pages = [page];
              const cursors = new Set<string>();
              while (page.nextCursor) {
                if (cursors.has(page.nextCursor))
                  return yield* new ProjectImportError({
                    message: "The provider repeated a history cursor.",
                  });
                cursors.add(page.nextCursor);
                page = yield* readHistory({ ...historyInput, cursor: page.nextCursor });
                pages.push(page);
              }
              const existingIds = new Set(legacyMessages.map((message) => message.messageId));
              let previousDate = Date.parse(legacyMessages.at(-1)!.createdAt);
              page = {
                nextCursor: null,
                messages: pages
                  .reverse()
                  .flatMap((entry) => entry.messages)
                  .flatMap((message) => {
                    if (existingIds.has(message.messageId)) return [];
                    existingIds.add(message.messageId);
                    previousDate = Math.max(previousDate + 1, Date.parse(message.createdAt));
                    return [
                      {
                        ...message,
                        createdAt: new Date(previousDate).toISOString(),
                        updatedAt: new Date(
                          Math.max(previousDate, Date.parse(message.updatedAt)),
                        ).toISOString(),
                      },
                    ];
                  }),
              };
            }
            history = {
              sync,
              sourceInstanceId: sourceAccount.instanceId,
              ...(transcriptFile ? { transcriptFile } : {}),
              provider: source.provider,
              threadId,
              nativeId,
              ...(copied?.codexImportGeneration
                ? { codexImportGeneration: copied.codexImportGeneration }
                : {}),
              providerInstanceId: copyAccount.instanceId,
              sourceHome: copyHome,
              sourceCwd: source.cwd,
              sourceCreatedAt: source.createdAt,
              ...(runtimeCwd ? { cwd: runtimeCwd } : {}),
              cursor: null,
              before: null,
              revision: 0,
              pending: page,
            };
            yield* options.repository.saveHistory(history);
          }
          yield* applyInitialHistoryPage(history);
        });
        // Cleanup failure must be surfaced. It cannot be silently reported as a
        // successful import with an unproven provider process still attached.
        if (canCopyNative) {
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const result = yield* Effect.exit(restore(importHistory));
              yield* options.providerService.stopRuntimeSession!({ threadId });
              yield* result;
            }),
          );
        } else {
          yield* importHistory;
        }
        yield* options.orchestrationEngine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.makeUnsafe(crypto.randomUUID()),
          threadId,
          session: {
            threadId,
            providerName: source.provider,
            providerInstanceId: copyAccount.instanceId,
            status: "stopped",
            runtimeMode: "approval-required",
            activeTurnId: null,
            lastError: null,
            updatedAt: createdAt,
          },
          createdAt,
        });
        if (source.archived)
          yield* options.orchestrationEngine.dispatch({
            type: "thread.archive",
            commandId: CommandId.makeUnsafe(`project-import:${threadId}:archive`),
            threadId,
          });
        yield* options.repository.complete(source.key);
        return {
          projectId: project.id,
          threadId,
          status: "imported",
        } satisfies ImportProjectResult;
      }),
    );
  // Only follow exact, unmodified transcript prefixes. Never splice messages
  // into a native fork or a chat with a local turn. Each pass is sequential.
  const syncTranscripts = Effect.fn(function* () {
    const { settings, revision } = yield* options.serverSettings.getSnapshot;
    if (!settings.syncImportedTranscripts) return;
    const sources = resolveProjectImportSources(settings, IMPORT_PROVIDERS, sourcePaths);
    const model = yield* options.orchestrationEngine.getReadModel();
    const liveProjects = new Set(
      model.projects.filter((project) => project.deletedAt === null).map((project) => project.id),
    );
    const byId = new Map(model.threads.map((thread) => [thread.id, thread]));
    for (const origin of yield* options.repository.list()) {
      if (origin.status !== "completed" || !settings.providers[origin.provider]?.enabled) continue;
      const thread = byId.get(origin.threadId);
      if (
        !thread ||
        !liveProjects.has(thread.projectId) ||
        thread.archivedAt ||
        thread.deletedAt ||
        thread.latestTurn ||
        thread.session?.activeTurnId
      )
        continue;
      yield* Effect.gen(function* () {
        const state = yield* options.repository.getHistory(origin.threadId);
        if (
          !state ||
          state.pending ||
          state.provider !== origin.provider ||
          state.sync === false ||
          ((origin.provider === "codex" || origin.provider === "claudeAgent") && !state.sync) ||
          state.nativeId !== origin.externalId
        )
          return;
        const source = sources.find(
          (s) =>
            s.enabled &&
            s.instanceId === (state.sourceInstanceId ?? state.providerInstanceId) &&
            s.provider === state.provider,
        );
        if (
          !source ||
          !sources.some(
            (s) =>
              s.instanceId === state.providerInstanceId &&
              s.provider === state.provider &&
              s.enabled,
          ) ||
          (yield* projectImportPromise(() =>
            source.exportDir && !state.transcriptFile
              ? canonicalImportPath(source.exportDir)
              : resolveProjectImportSourceHome(source),
          )) !== state.sourceHome
        )
          return;
        if ((yield* options.serverSettings.getSnapshot).revision !== revision) return;
        const { messages } = yield* readHistory({
          transcriptFile: state.transcriptFile,
          unassigned: state.sourceCwd === unassignedRoot(source),
          sync: state.sync,
          claudeEnvironment: source.claudeEnvironment,
          provider: state.provider,
          threadId: thread.id,
          nativeId: state.nativeId,
          sourceHome: state.sourceHome,
          sourceCwd: state.sourceCwd,
          sourceCreatedAt: state.sourceCreatedAt,
        });
        const old = yield* options.repository.getTranscript(thread.id);
        if (
          !old.length ||
          messages.length <= old.length ||
          !old.every(
            (row, i) =>
              row.messageId === messages[i]?.messageId &&
              row.role === messages[i]?.role &&
              row.text === messages[i]?.text &&
              row.createdAt === messages[i]?.createdAt,
          )
        )
          return;
        for (let offset = old.length; offset < messages.length; offset += 20) {
          const batch = messages.slice(offset, offset + 20);
          // Revalidate on the next pass if the user paused sync or changed
          // accounts during a read or between batches.
          if ((yield* options.serverSettings.getSnapshot).revision !== revision) return;
          yield* options.orchestrationEngine.dispatch({
            type: "thread.messages.import",
            // Rejected commands also have permanent receipts. Give each pass a
            // fresh attempt and let the expected tail guard against duplicate writes.
            commandId: CommandId.makeUnsafe(`project-sync:${thread.id}:${crypto.randomUUID()}`),
            threadId: thread.id,
            expectedLastMessageId: messages[offset - 1]!.messageId,
            messages: batch,
            createdAt: batch[0]!.createdAt,
          });
        }
      }).pipe(Effect.catch(() => Effect.logWarning("Could not refresh an imported transcript.")));
    }
  });
  return {
    syncTranscripts,
    listProjectImports,
    listProjectImportThreads,
    findProjectImportSessions,
    importProject,
    loadProjectImportHistory,
  };
}
