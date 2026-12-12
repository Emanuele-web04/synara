import {
  type HubWorkItem,
  type ModelSelection,
  type ProjectActivity,
  type ProjectAgentDeleteGroupResult,
  type ProjectAgentOverview,
  type ProjectAgentStreamEvent,
  type ProjectAgentWorkerRouting,
  type ProjectDocumentHead,
  type ProjectDocumentRevision,
  type ProjectEvidence,
  type ProjectId,
  type ProjectTask,
  type ProjectThreadIndexEntry,
  type ThreadId,
} from "@synara/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { mergeHubWorkItems } from "./hubWorkItems";
import { readNativeApi } from "~/nativeApi";
import {
  projectAgentOverviewWithConfig,
  projectAgentOverviewConfigured,
} from "./projectAgentOverview.logic";
import { useProjectAgentSummariesStore } from "./useProjectAgentSummaries";
import { settleAttempt } from "~/lib/settle";

/**
 * Runs one thread-index listing, then one more for every burst queued meanwhile. `refresh`
 * resolves false when there is no project to list, which ends the run.
 */
function drainThreadIndexRefreshes(
  pending: { inFlight: boolean; queued: boolean },
  refresh: () => Promise<boolean>,
): void {
  void refresh().then((ran) => {
    pending.inFlight = false;
    if (!ran) {
      pending.queued = false;
      return;
    }
    if (!pending.queued) return;
    pending.queued = false;
    pending.inFlight = true;
    drainThreadIndexRefreshes(pending, refresh);
  });
}

export function useProjectAgent(input: {
  readonly projectId: ProjectId | null;
  readonly enabled: boolean;
}) {
  const [overview, setOverview] = useState<ProjectAgentOverview | null>(null);
  const workItemsRef = useRef<{ projectId: ProjectId | null; items: readonly HubWorkItem[] }>({
    projectId: null,
    items: [],
  });
  const mergeWorkItems = useCallback((projectId: ProjectId, items: readonly HubWorkItem[]) => {
    const previous = workItemsRef.current;
    const merged = mergeHubWorkItems(previous.projectId === projectId ? previous.items : [], items);
    workItemsRef.current = { projectId, items: merged };
    return merged;
  }, []);
  const applyOverview = useCallback(
    (next: ProjectAgentOverview) => {
      const hubWorkItems = mergeWorkItems(next.projectId, next.hubWorkItems ?? []);
      setOverview((previous) => {
        if (previous?.projectId !== next.projectId) return { ...next, hubWorkItems };
        const newer =
          previous.config && previous.config.revision > (next.config?.revision ?? 0)
            ? projectAgentOverviewWithConfig(next, previous.config)
            : next;
        return {
          ...newer,
          hubWorkItems,
          goal:
            previous.goal &&
            previous.goal.id === next.goal?.id &&
            previous.goal.revision > next.goal.revision
              ? previous.goal
              : next.goal,
        };
      });
    },
    [mergeWorkItems],
  );
  const [tasks, setTasks] = useState<ReadonlyArray<ProjectTask>>([]);
  const [activity, setActivity] = useState<ReadonlyArray<ProjectActivity>>([]);
  const [activityCursor, setActivityCursor] = useState<string | null>(null);
  const [documents, setDocuments] = useState<ReadonlyArray<ProjectDocumentHead>>([]);
  const [threads, setThreads] = useState<ReadonlyArray<ProjectThreadIndexEntry>>([]);
  const [error, setError] = useState<string | null>(null);
  // Mutations fail through `setError`, but the state value only lands on the next
  // render — callers that need the message synchronously (toasts) read the ref.
  const errorRef = useRef<string | null>(null);
  const reportError = useCallback((message: string | null) => {
    errorRef.current = message;
    setError(message);
  }, []);
  const readError = useCallback(() => errorRef.current, []);
  const [busy, setBusy] = useState(false);
  const projectIdRef = useRef(input.projectId);
  const loadGeneration = useRef(0);
  // Mirrors the rendered overview's configured flag so stream events can tell a
  // first-configure transition (load the lists) from a relink (index refresh only).
  const overviewConfiguredRef = useRef(false);
  const projectId = input.enabled ? input.projectId : null;
  const api = readNativeApi()?.projectAgent;
  // Each visit has its own identity, even when navigating A → B → A.
  const owner = useMemo(() => ({ projectId, api }), [projectId, api]);
  const active = useRef<typeof owner | null>(null);
  const isCurrent = useCallback(
    () => active.current === owner && owner.api === readNativeApi()?.projectAgent,
    [owner],
  );
  const indexGeneration = useRef(0);
  const threadIndexRefreshRef = useRef({ inFlight: false, queued: false });
  const pendingLoad = useRef<Set<ProjectAgentStreamEvent["type"]> | null>(null);
  useLayoutEffect(() => {
    active.current = owner;
    projectIdRef.current = owner.projectId;
    threadIndexRefreshRef.current = { inFlight: false, queued: false };
    workItemsRef.current = { projectId: null, items: [] };
    overviewConfiguredRef.current = false;
    setOverview(null);
    setTasks([]);
    setActivity([]);
    setActivityCursor(null);
    setDocuments([]);
    setThreads([]);
    setBusy(false);
    reportError(null);
    return () => {
      active.current = null;
      projectIdRef.current = null;
      pendingLoad.current = null;
      ++loadGeneration.current;
      ++indexGeneration.current;
    };
  }, [owner, reportError]);
  useLayoutEffect(() => {
    overviewConfiguredRef.current =
      overview?.projectId === owner.projectId && projectAgentOverviewConfigured(overview);
  }, [overview, owner]);

  const load = useCallback(async () => {
    if (!isCurrent() || !api || !projectId) return;
    const generation = ++loadGeneration.current;
    const changes = new Set<ProjectAgentStreamEvent["type"]>();
    pendingLoad.current = changes;
    const current = () => isCurrent() && generation === loadGeneration.current;
    try {
      const next = await api.getOverview({ projectId });
      if (!current() || next.projectId !== projectId) return;
      if (!changes.has("snapshot")) {
        const items = mergeWorkItems(projectId, next.hubWorkItems ?? []);
        setOverview((previous) => {
          if (previous?.projectId !== projectId) return { ...next, hubWorkItems: items };
          const merged =
            changes.has("config-upserted") && previous.config
              ? projectAgentOverviewWithConfig(next, previous.config)
              : next;
          return {
            ...merged,
            hubWorkItems: items,
            goal: changes.has("goal-upserted") ? previous.goal : next.goal,
            digest: changes.has("digest-upserted") ? previous.digest : next.digest,
          };
        });
      }
      if (next.configured || changes.has("snapshot")) {
        const indexRequest = ++indexGeneration.current;
        const results = await Promise.allSettled([
          api.listTasks({ projectId, includeArchived: true }).then((list) => {
            if (current())
              setTasks((previous) => {
                if (!changes.has("task-upserted")) return list.tasks;
                const tasks = new Map(list.tasks.map((task) => [task.id, task]));
                for (const task of previous)
                  if ((tasks.get(task.id)?.revision ?? -1) < task.revision)
                    tasks.set(task.id, task);
                return [...tasks.values()];
              });
          }),
          api.listActivity({ projectId }).then((page) => {
            if (!current()) return;
            setActivity((previous) =>
              changes.has("activity-appended")
                ? [
                    ...previous.filter(
                      (entry) => !page.activity.some((row) => row.id === entry.id),
                    ),
                    ...page.activity,
                  ]
                : page.activity,
            );
            setActivityCursor(page.nextCursor);
          }),
          api.listDocuments({ projectId }).then((list) => {
            if (current())
              setDocuments((previous) => {
                if (!changes.has("document-head-updated")) return list.documents;
                const heads = new Map(list.documents.map((doc) => [doc.logicalPath, doc]));
                for (const doc of previous) {
                  if ((heads.get(doc.logicalPath)?.revision ?? 0) < doc.revision)
                    heads.set(doc.logicalPath, doc);
                }
                return [...heads.values()];
              });
          }),
          api.listThreadIndex({ projectId }).then((index) => {
            if (current() && indexRequest === indexGeneration.current) setThreads(index.threads);
          }),
        ]);
        if (!current()) return;
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      } else {
        setTasks([]);
        setActivity([]);
        setActivityCursor(null);
        setDocuments([]);
        setThreads([]);
      }
      reportError(null);
    } catch (cause) {
      if (current())
        reportError(cause instanceof Error ? cause.message : "Failed to load project coordinator.");
    } finally {
      if (current()) pendingLoad.current = null;
    }
  }, [isCurrent, api, projectId, mergeWorkItems, reportError]);

  // `thread-index-upserted` events patch membership directly; a full re-list
  // still runs when config links/unlinks or task upserts could change it.
  // One refresh in flight at a time; a burst coalesces into a single
  // follow-up listing.
  const refreshThreadIndex = useCallback(() => {
    if (!readNativeApi()?.projectAgent || !projectIdRef.current) return;
    const pending = threadIndexRefreshRef.current;
    if (pending.inFlight) {
      pending.queued = true;
      return;
    }
    pending.inFlight = true;
    // Each pass re-reads the project; a queued burst runs as one more listing.
    drainThreadIndexRefreshes(pending, async () => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId) return false;
      const generation = ++indexGeneration.current;
      try {
        const index = await api.projectAgent.listThreadIndex({ projectId });
        if (isCurrent() && indexGeneration.current === generation) {
          setThreads(index.threads);
        }
      } catch {
        // A dropped refresh keeps the last index — the next event retries it.
      }
      return true;
    });
  }, [isCurrent]);

  useEffect(() => {
    if (!input.enabled || !input.projectId) {
      setOverview(null);
      setTasks([]);
      setActivity([]);
      return;
    }
    void load();
    const api = readNativeApi();
    const subscribedProjectId = input.projectId;
    if (!api?.projectAgent || !subscribedProjectId) return;
    void api.projectAgent.subscribe({ projectId: subscribedProjectId }).catch(() => undefined);
    const unsubscribeEvents = api.projectAgent.onEvent((event: ProjectAgentStreamEvent) => {
      const current = projectIdRef.current;
      if (!current || !isCurrent()) return;
      // Events stream for every subscribed project on the client — apply only this
      // project's events and only the slice each event actually changed.
      if (event.type === "snapshot") {
        if (event.overview.projectId === current) {
          pendingLoad.current?.add(event.type);
          applyOverview(event.overview);
        }
        return;
      }
      if (event.type === "work-item-upserted") {
        if (event.projectId === current) {
          const items = mergeWorkItems(current, [event.workItem]);
          setOverview((overview) =>
            overview?.projectId === current
              ? {
                  ...overview,
                  hubWorkItems: items,
                }
              : overview,
          );
        }
        return;
      }
      if (event.type === "config-upserted") {
        if (event.config.projectId === current) {
          pendingLoad.current?.add(event.type);
          const wasConfigured = overviewConfiguredRef.current;
          setOverview((overview) =>
            overview && overview.projectId === current
              ? projectAgentOverviewWithConfig(overview, event.config)
              : overview,
          );
          if (wasConfigured) {
            refreshThreadIndex();
          } else {
            // First configure while the panel is open: the task/activity/document/
            // thread lists behind the overview only exist once loaded.
            void load();
          }
        }
        return;
      }
      if (event.type === "goal-upserted") {
        if (event.goal.projectId === current) {
          pendingLoad.current?.add(event.type);
          setOverview((overview) =>
            overview && overview.projectId === current
              ? { ...overview, goal: event.goal }
              : overview,
          );
        }
        return;
      }
      if (event.type === "digest-upserted") {
        if (event.digest.projectId === current) {
          pendingLoad.current?.add(event.type);
          setOverview((overview) =>
            overview && overview.projectId === current
              ? { ...overview, digest: event.digest }
              : overview,
          );
        }
        return;
      }
      if (event.type === "task-upserted") {
        if (event.task.projectId === current) {
          pendingLoad.current?.add(event.type);
          setTasks((tasks) => {
            const index = tasks.findIndex((task) => task.id === event.task.id);
            if (index === -1) return [...tasks, event.task];
            if ((tasks[index]?.revision ?? 0) > event.task.revision) return tasks;
            const next = [...tasks];
            next[index] = event.task;
            return next;
          });
          refreshThreadIndex();
        }
        return;
      }
      if (event.type === "thread-index-upserted") {
        if (event.projectId === current) {
          if (pendingLoad.current || threadIndexRefreshRef.current.inFlight) {
            ++indexGeneration.current;
            refreshThreadIndex();
          }
          // The coordinator's own thread creations (e.g. a worker in a linked
          // repo) land here — merge rows so the Threads tab shows them without
          // waiting for the next full index listing.
          setThreads((threads) => {
            const next = [...threads];
            for (const entry of event.threads) {
              const index = next.findIndex((row) => row.threadId === entry.threadId);
              if (index === -1) {
                next.push(entry);
              } else {
                next[index] = entry;
              }
            }
            return next;
          });
        }
        return;
      }
      if (event.type === "activity-appended") {
        if (event.activity.projectId === current) {
          pendingLoad.current?.add(event.type);
          setActivity((activity) =>
            activity.some((entry) => entry.id === event.activity.id)
              ? activity
              : [event.activity, ...activity],
          );
        }
        return;
      }
      if (event.type === "document-head-updated") {
        if (event.head.projectId === current) {
          pendingLoad.current?.add(event.type);
          setDocuments((documents) => {
            const index = documents.findIndex(
              (document) => document.logicalPath === event.head.logicalPath,
            );
            if (index === -1) return [...documents, event.head];
            if ((documents[index]?.revision ?? 0) > event.head.revision) return documents;
            const next = [...documents];
            next[index] = event.head;
            return next;
          });
        }
        return;
      }
    });
    return () => {
      unsubscribeEvents();
      void api.projectAgent.unsubscribe({ projectId: subscribedProjectId }).catch(() => undefined);
    };
  }, [
    input.enabled,
    input.projectId,
    isCurrent,
    load,
    refreshThreadIndex,
    applyOverview,
    mergeWorkItems,
  ]);

  const runMutation = useCallback(
    async (
      work: (
        api: NonNullable<ReturnType<typeof readNativeApi>>["projectAgent"],
        projectId: ProjectId,
      ) => Promise<void>,
    ) => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId) return false;
      const projectAgent = api.projectAgent;
      setBusy(true);
      return settleAttempt(
        async () => {
          await work(projectAgent, projectId);
          if (isCurrent() && projectIdRef.current === projectId) await load();
          return isCurrent();
        },
        (cause) => {
          if (isCurrent() && projectIdRef.current === projectId) {
            reportError(cause instanceof Error ? cause.message : "Project action failed.");
          }
          return false;
        },
        () => {
          if (isCurrent() && projectIdRef.current === projectId) setBusy(false);
        },
      );
    },
    [load, reportError, isCurrent],
  );

  const configure = useCallback(
    async (input: {
      modelSelection: ModelSelection;
      coordinatorName?: string | undefined;
      workerRouting?: ProjectAgentWorkerRouting | undefined;
      limits?:
        | (ProjectAgentOverview["config"] extends infer C
            ? C extends { limits: infer L }
              ? L
              : never
            : never)
        | undefined;
      importedInstructions?: string | undefined;
      expectedRevision?: number | undefined;
      goal?: string | undefined;
      icon?: string | undefined;
      autoMemoryEnabled?: boolean | undefined;
      userDisplayName?: string | undefined;
      requestId?: string | undefined;
      libraryPath?: string | undefined;
      libraryRemoteUrl?: string | undefined;
      libraryPushOnChange?: boolean | undefined;
    }) =>
      runMutation(async (projectAgent, projectId) => {
        const overview = await projectAgent.configure({
          requestId: input.requestId ?? crypto.randomUUID(),
          projectId,
          coordinatorModelSelection: input.modelSelection,
          ...(input.coordinatorName ? { coordinatorName: input.coordinatorName } : {}),
          ...(input.workerRouting ? { workerRouting: input.workerRouting } : {}),
          ...(input.limits ? { limits: input.limits } : {}),
          ...(input.importedInstructions?.trim()
            ? { importedInstructions: input.importedInstructions }
            : {}),
          ...(input.expectedRevision !== undefined
            ? { expectedRevision: input.expectedRevision }
            : {}),
          ...(input.goal !== undefined ? { goal: input.goal } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.autoMemoryEnabled !== undefined
            ? { autoMemoryEnabled: input.autoMemoryEnabled }
            : {}),
          ...(input.userDisplayName?.trim()
            ? { userDisplayName: input.userDisplayName.trim() }
            : {}),
          ...(input.libraryPath !== undefined ? { libraryPath: input.libraryPath } : {}),
          ...(input.libraryRemoteUrl !== undefined
            ? { libraryRemoteUrl: input.libraryRemoteUrl }
            : {}),
          ...(input.libraryPushOnChange !== undefined
            ? { libraryPushOnChange: input.libraryPushOnChange }
            : {}),
        });
        if (isCurrent()) useProjectAgentSummariesStore.getState().applyOverview(overview);
      }),
    [runMutation, isCurrent],
  );

  const linkProject = useCallback(
    async (linkedProjectId: ProjectId) =>
      runMutation(async (projectAgent, projectId) => {
        const overview = await projectAgent.linkProject({
          requestId: crypto.randomUUID(),
          projectId,
          linkedProjectId,
        });
        if (isCurrent()) useProjectAgentSummariesStore.getState().applyOverview(overview);
      }),
    [runMutation, isCurrent],
  );

  const unlinkProject = useCallback(
    async (linkedProjectId: ProjectId) =>
      runMutation(async (projectAgent, projectId) => {
        const overview = await projectAgent.unlinkProject({
          requestId: crypto.randomUUID(),
          projectId,
          linkedProjectId,
        });
        if (isCurrent()) useProjectAgentSummariesStore.getState().applyOverview(overview);
      }),
    [runMutation, isCurrent],
  );

  // Lifecycle ops share the same runMutation wrapper but take the input's
  // projectId so a settings dialog can act on any group, not just the one
  // currently bound to this hook.
  const groupControl = useCallback(
    async (
      projectId: ProjectId,
      call: (
        projectAgent: NonNullable<ReturnType<typeof readNativeApi>>["projectAgent"],
      ) => Promise<ProjectAgentOverview>,
    ) => {
      const api = readNativeApi();
      if (!isCurrent() || !api?.projectAgent) return null;
      const projectAgent = api.projectAgent;
      setBusy(true);
      return settleAttempt(
        async () => {
          const overview = await call(projectAgent);
          if (isCurrent()) useProjectAgentSummariesStore.getState().applyOverview(overview);
          if (isCurrent() && projectIdRef.current === projectId) await load();
          return isCurrent() ? overview : null;
        },
        (cause) => {
          if (isCurrent() && projectIdRef.current === projectId) {
            setError(cause instanceof Error ? cause.message : "Hub action failed.");
          }
          return null;
        },
        () => {
          if (isCurrent() && projectIdRef.current === projectId) setBusy(false);
        },
      );
    },
    [load, isCurrent],
  );

  const pauseGroup = useCallback(
    async (projectId: ProjectId) =>
      groupControl(projectId, (projectAgent) =>
        projectAgent.pauseGroup({ requestId: crypto.randomUUID(), projectId }),
      ),
    [groupControl],
  );

  const resumeGroup = useCallback(
    async (projectId: ProjectId) =>
      groupControl(projectId, (projectAgent) =>
        projectAgent.resumeGroup({ requestId: crypto.randomUUID(), projectId }),
      ),
    [groupControl],
  );

  const archiveGroup = useCallback(
    async (projectId: ProjectId) =>
      groupControl(projectId, (projectAgent) =>
        projectAgent.archiveGroup({ requestId: crypto.randomUUID(), projectId }),
      ),
    [groupControl],
  );

  const unarchiveGroup = useCallback(
    async (projectId: ProjectId) =>
      groupControl(projectId, (projectAgent) =>
        projectAgent.unarchiveGroup({ requestId: crypto.randomUUID(), projectId }),
      ),
    [groupControl],
  );

  const restartCoordinator = useCallback(
    async (projectId: ProjectId) =>
      groupControl(projectId, (projectAgent) =>
        projectAgent.restartCoordinator({ requestId: crypto.randomUUID(), projectId }),
      ),
    [groupControl],
  );

  const deleteGroup = useCallback(
    async (projectId: ProjectId, confirmName: string, options?: { requireEmpty?: boolean }) => {
      const api = readNativeApi();
      if (!isCurrent() || !api?.projectAgent) return null;
      const projectAgent = api.projectAgent;
      setBusy(true);
      return settleAttempt(
        async () => {
          const result: ProjectAgentDeleteGroupResult = await projectAgent.deleteGroup({
            requestId: crypto.randomUUID(),
            projectId,
            confirmName,
            ...(options?.requireEmpty === true ? { requireEmpty: true } : {}),
          });
          return result;
        },
        (cause) => {
          if (isCurrent() && projectIdRef.current === projectId) {
            setError(cause instanceof Error ? cause.message : "Hub action failed.");
          }
          return null;
        },
        () => {
          if (isCurrent() && projectIdRef.current === projectId) setBusy(false);
        },
      );
    },
    [isCurrent],
  );

  const startGoal = useCallback(
    async (objective: string) =>
      runMutation(async (projectAgent, projectId) => {
        await projectAgent.startGoal({
          requestId: crypto.randomUUID(),
          projectId,
          objective,
        });
      }),
    [runMutation],
  );

  const pauseGoal = useCallback(async () => {
    const goal = overview?.goal;
    if (!goal) return;
    await runMutation(async (projectAgent, projectId) => {
      await projectAgent.pauseGoal({
        requestId: crypto.randomUUID(),
        projectId,
        goalId: goal.id,
        expectedRevision: goal.revision,
      });
    });
  }, [overview?.goal, runMutation]);

  const resumeGoal = useCallback(async () => {
    const goal = overview?.goal;
    if (!goal) return;
    await runMutation(async (projectAgent, projectId) => {
      await projectAgent.resumeGoal({
        requestId: crypto.randomUUID(),
        projectId,
        goalId: goal.id,
        expectedRevision: goal.revision,
      });
    });
  }, [overview?.goal, runMutation]);

  const stopGoal = useCallback(async () => {
    const goal = overview?.goal;
    if (!goal) return;
    await runMutation(async (projectAgent, projectId) => {
      await projectAgent.stopGoal({
        requestId: crypto.randomUUID(),
        projectId,
        goalId: goal.id,
        expectedRevision: goal.revision,
      });
    });
  }, [overview?.goal, runMutation]);

  const createTask = useCallback(
    async (title: string) => {
      const goal = overview?.goal;
      if (!goal) return;
      await runMutation(async (projectAgent, projectId) => {
        await projectAgent.createTask({
          requestId: crypto.randomUUID(),
          projectId,
          goalId: goal.id,
          title,
        });
      });
    },
    [overview?.goal, runMutation],
  );

  const acceptTask = useCallback(
    async (task: ProjectTask) =>
      runMutation(async (projectAgent, projectId) => {
        if (task.projectId !== projectId) return;
        await projectAgent.updateTask({
          requestId: crypto.randomUUID(),
          projectId,
          taskId: task.id,
          expectedRevision: task.revision,
          accept: true,
        });
      }),
    [runMutation],
  );

  const archiveTask = useCallback(
    async (task: ProjectTask) =>
      runMutation(async (projectAgent, projectId) => {
        if (task.projectId !== projectId) return;
        await projectAgent.updateTask({
          requestId: crypto.randomUUID(),
          projectId,
          taskId: task.id,
          expectedRevision: task.revision,
          archived: true,
        });
      }),
    [runMutation],
  );

  const updateTaskStatus = useCallback(
    async (task: ProjectTask, input: { status?: ProjectTask["status"]; archived?: boolean }) =>
      runMutation(async (projectAgent, projectId) => {
        if (task.projectId !== projectId) return;
        await projectAgent.updateTask({
          requestId: crypto.randomUUID(),
          projectId,
          taskId: task.id,
          expectedRevision: task.revision,
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
        });
      }),
    [runMutation],
  );

  const loadEvidence = useCallback(
    async (taskId: ProjectTask["id"]) => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId)
        return [] as ReadonlyArray<ProjectEvidence>;
      const listed = await api.projectAgent.listEvidence({ projectId, taskId });
      return listed.evidence;
    },
    [isCurrent],
  );

  const loadMoreActivity = useCallback(async () => {
    const api = readNativeApi();
    const projectId = projectIdRef.current;
    if (!isCurrent() || !api?.projectAgent || !projectId || !activityCursor) return;
    const page = await api.projectAgent.listActivity({ projectId, cursor: activityCursor });
    if (!isCurrent() || projectIdRef.current !== projectId) return;
    setActivity((current) => [...current, ...page.activity]);
    setActivityCursor(page.nextCursor);
  }, [activityCursor, isCurrent]);

  const excludeThread = useCallback(
    async (threadId: ThreadId, excluded: boolean) =>
      runMutation(async (projectAgent, projectId) => {
        await projectAgent.excludeThread({
          requestId: crypto.randomUUID(),
          projectId,
          threadId,
          excluded,
        });
      }),
    [runMutation],
  );

  const backfillSummaries = useCallback(
    async () =>
      runMutation(async (projectAgent, projectId) => {
        await projectAgent.backfillSummaries({
          requestId: crypto.randomUUID(),
          projectId,
        });
      }),
    [runMutation],
  );

  const refreshDigest = useCallback(
    async () =>
      runMutation(async (projectAgent, projectId) => {
        await projectAgent.refreshDigest({
          requestId: crypto.randomUUID(),
          projectId,
        });
      }),
    [runMutation],
  );

  const readDocument = useCallback(
    async (logicalPath: string, revision?: number) => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId) return null;
      return api.projectAgent.readDocument({
        projectId,
        logicalPath,
        ...(revision ? { revision } : {}),
      });
    },
    [isCurrent],
  );

  const writeDocument = useCallback(
    async (input: {
      logicalPath: string;
      content: string;
      expectedRevision?: number;
      importExternal?: boolean;
    }) => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId) {
        throw new Error("Project coordinator is unavailable.");
      }
      return api.projectAgent.writeDocument({
        requestId: crypto.randomUUID(),
        projectId,
        logicalPath: input.logicalPath,
        content: input.content,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
        ...(input.importExternal ? { importExternal: true } : {}),
      });
    },
    [isCurrent],
  );

  const exportDocuments = useCallback(
    async (logicalPaths: ReadonlyArray<string>, destinationDirectory: string) => {
      const api = readNativeApi();
      const projectId = projectIdRef.current;
      if (!isCurrent() || !api?.projectAgent || !projectId) return;
      await api.projectAgent.exportDocuments({
        requestId: crypto.randomUUID(),
        projectId,
        logicalPaths: [...logicalPaths],
        destinationDirectory,
      });
    },
    [isCurrent],
  );

  return {
    overview,
    tasks,
    activity,
    activityCursor,
    documents,
    threads,
    error,
    busy,
    load,
    readError,
    configure,
    linkProject,
    unlinkProject,
    pauseGroup,
    resumeGroup,
    archiveGroup,
    unarchiveGroup,
    restartCoordinator,
    deleteGroup,
    startGoal,
    pauseGoal,
    resumeGoal,
    stopGoal,
    createTask,
    acceptTask,
    archiveTask,
    updateTaskStatus,
    loadEvidence,
    loadMoreActivity,
    excludeThread,
    backfillSummaries,
    refreshDigest,
    readDocument,
    writeDocument,
    exportDocuments,
    setError,
  };
}

export type LoadedDocument = Awaited<
  ReturnType<ReturnType<typeof useProjectAgent>["readDocument"]>
>;
export type SavedDocument = ProjectDocumentRevision;
