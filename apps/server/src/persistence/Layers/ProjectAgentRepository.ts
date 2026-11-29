import { createHash } from "node:crypto";
import {
  AutomationId,
  IsoDateTime,
  ProjectActivity,
  ProjectAgentConfig,
  ProjectAgentLimits,
  ProjectAgentWorkerRouting,
  ProjectDigest,
  ProjectDocumentHead,
  ProjectDocumentRevision,
  ProjectEvidence,
  ProjectGoal,
  ProjectGoalId,
  ProjectGoalStatus,
  ProjectId,
  ProjectInboxEvent,
  ProjectManagedWorker,
  ProjectTask,
  ProjectTaskAttempt,
  ProjectTaskId,
  ProjectThreadIndexEntry,
  ModelSelection,
  ProviderStartOptions,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import {
  toPersistenceDecodeError,
  toPersistenceSqlError,
  toPersistenceSqlOrDecodeError,
} from "../Errors.ts";
import {
  ProjectAgentReceipt,
  ProjectAgentRepository,
  WORKER_BATCH_ROLLUP_RETRY_OPERATION,
  workerBatchRollupRetryPrefix,
  type ProjectAgentConfigSummaryRow,
  type ProjectAgentRepositoryShape,
  normalizeDigestError,
} from "../Services/ProjectAgentRepository.ts";

// Previous versions stored one outcome per worker in this key. Adapt oversized
// roll-ups on read so their durable inbox IDs, dedupe keys and cursor order survive.
function decodeInboxRow(row: Record<string, unknown>) {
  const source = row.sourceEventId;
  const legacyRollup =
    row.eventType === "workers.settled" &&
    typeof source === "string" &&
    source.length > 256 &&
    source.startsWith("worker-batch:");
  return Schema.decodeUnknownEffect(ProjectInboxEvent)({
    ...row,
    sourceEventId: legacyRollup
      ? `worker-batch:legacy:${createHash("sha256").update(source).digest("hex")}`
      : source,
    eligibleWake: row.eligibleWake === 1 || row.eligibleWake === true,
  });
}

const ConfigRow = Schema.Struct({
  projectId: ProjectId,
  coordinatorThreadId: ThreadId,
  coordinatorName: ProjectAgentConfig.fields.coordinatorName,
  coordinatorModelSelection: Schema.fromJsonString(ModelSelection),
  coordinatorProviderOptions: Schema.NullOr(Schema.fromJsonString(ProviderStartOptions)),
  workerRouting: Schema.NullOr(Schema.fromJsonString(ProjectAgentWorkerRouting)),
  limits: Schema.fromJsonString(ProjectAgentLimits),
  captureEnabled: Schema.Number,
  enabled: Schema.Number,
  automationId: ProjectAgentConfig.fields.automationId,
  revision: ProjectAgentConfig.fields.revision,
  createdAt: ProjectAgentConfig.fields.createdAt,
  updatedAt: ProjectAgentConfig.fields.updatedAt,
  disabledAt: ProjectAgentConfig.fields.disabledAt,
  goal: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String),
  coordinatorIcon: Schema.NullOr(Schema.String),
  coordinatorColor: Schema.NullOr(Schema.String),
  autoMemoryEnabled: Schema.Number,
  libraryPath: Schema.NullOr(Schema.String),
  libraryRemoteUrl: Schema.NullOr(Schema.String),
  libraryPushOnChange: Schema.Number,
  pausedAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  pausedAutomationIds: Schema.NullOr(Schema.fromJsonString(Schema.Array(AutomationId))),
});

const GoalRow = Schema.Struct({
  id: ProjectGoal.fields.id,
  projectId: ProjectId,
  objective: ProjectGoal.fields.objective,
  authorizationSource: ProjectGoal.fields.authorizationSource,
  scopeVersion: ProjectGoal.fields.scopeVersion,
  acceptanceCriteria: ProjectGoal.fields.acceptanceCriteria,
  limits: Schema.fromJsonString(ProjectAgentLimits),
  status: ProjectGoal.fields.status,
  continuationCount: ProjectGoal.fields.continuationCount,
  workerCreationCount: ProjectGoal.fields.workerCreationCount,
  authorizedAt: ProjectGoal.fields.authorizedAt,
  revision: ProjectGoal.fields.revision,
  createdAt: ProjectGoal.fields.createdAt,
  updatedAt: ProjectGoal.fields.updatedAt,
});

const TaskRow = Schema.Struct({
  id: ProjectTask.fields.id,
  projectId: ProjectId,
  goalId: ProjectGoalId,
  title: ProjectTask.fields.title,
  description: ProjectTask.fields.description,
  acceptanceCriteria: ProjectTask.fields.acceptanceCriteria,
  status: ProjectTask.fields.status,
  assignedThreadId: ProjectTask.fields.assignedThreadId,
  repairCount: ProjectTask.fields.repairCount,
  archivedAt: ProjectTask.fields.archivedAt,
  revision: ProjectTask.fields.revision,
  createdAt: ProjectTask.fields.createdAt,
  updatedAt: ProjectTask.fields.updatedAt,
});

const DependencyRow = Schema.Struct({
  taskId: ProjectTaskId,
  dependsOnTaskId: ProjectTaskId,
});

const ChangedRow = Schema.Struct({ changed: Schema.Number });

const WorkerRow = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  batchId: ProjectManagedWorker.fields.batchId,
  requestId: ProjectManagedWorker.fields.requestId,
  title: ProjectManagedWorker.fields.title,
  taskId: Schema.NullOr(ProjectTaskId),
  settledAt: Schema.NullOr(IsoDateTime),
  settleOutcome: ProjectManagedWorker.fields.settleOutcome,
  waitingSince: Schema.NullOr(IsoDateTime),
  stuckKind: ProjectManagedWorker.fields.stuckKind,
  stuckSince: Schema.NullOr(IsoDateTime),
  taskPrompt: Schema.NullOr(Schema.String),
  recoveryEpisode: Schema.NullOr(IsoDateTime),
  recoveryStep: Schema.Int,
  nudgeAt: Schema.NullOr(IsoDateTime),
  recoveriesUsed: Schema.Int,
  needsYou: Schema.Int,
  needsYouAt: Schema.NullOr(IsoDateTime),
  activeTurnOrigin: ProjectManagedWorker.fields.activeTurnOrigin,
  activeTurnCommandId: Schema.NullOr(Schema.String),
  resultSummary: Schema.NullOr(Schema.String),
  resultAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const SummaryRow = Schema.Struct({
  projectId: ProjectId,
  coordinatorName: ProjectAgentConfig.fields.coordinatorName,
  coordinatorThreadId: ThreadId,
  coordinatorIcon: Schema.NullOr(Schema.String),
  coordinatorColor: Schema.NullOr(Schema.String),
  revision: ProjectAgentConfig.fields.revision,
  goalStatus: Schema.NullOr(ProjectGoalStatus),
  goal: Schema.NullOr(Schema.String),
  pausedAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  instructionsHash: Schema.NullOr(Schema.String),
});

function toConfig(row: typeof ConfigRow.Type): ProjectAgentConfig {
  return {
    projectId: row.projectId,
    coordinatorThreadId: row.coordinatorThreadId,
    coordinatorName: row.coordinatorName,
    coordinatorModelSelection: row.coordinatorModelSelection,
    ...(row.coordinatorProviderOptions
      ? { coordinatorProviderOptions: row.coordinatorProviderOptions }
      : {}),
    ...(row.workerRouting ? { workerRouting: row.workerRouting } : {}),
    limits: row.limits,
    captureEnabled: row.captureEnabled === 1,
    enabled: row.enabled === 1,
    automationId: row.automationId,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    disabledAt: row.disabledAt,
    ...(row.goal && row.goal.length > 0 ? { goal: row.goal } : {}),
    ...(row.icon && row.icon.trim().length > 0 ? { icon: row.icon.trim() } : {}),
    ...(row.coordinatorIcon && row.coordinatorIcon.trim().length > 0
      ? { coordinatorIcon: row.coordinatorIcon.trim() }
      : {}),
    ...(row.coordinatorColor && row.coordinatorColor.trim().length > 0
      ? { coordinatorColor: row.coordinatorColor.trim() }
      : {}),
    autoMemoryEnabled: row.autoMemoryEnabled === 1,
    ...(row.libraryPath && row.libraryPath.length > 0 ? { libraryPath: row.libraryPath } : {}),
    ...(row.libraryRemoteUrl && row.libraryRemoteUrl.length > 0
      ? { libraryRemoteUrl: row.libraryRemoteUrl }
      : {}),
    libraryPushOnChange: row.libraryPushOnChange === 1,
    pausedAt: row.pausedAt,
    archivedAt: row.archivedAt,
    pausedAutomationIds: row.pausedAutomationIds ?? [],
  };
}

function toGoal(row: typeof GoalRow.Type): ProjectGoal {
  return { ...row };
}

function toWorker(row: typeof WorkerRow.Type): ProjectManagedWorker {
  return { ...row, needsYou: row.needsYou === 1 };
}

function toWorkerRow(worker: ProjectManagedWorker): typeof WorkerRow.Type {
  return { ...worker, needsYou: worker.needsYou ? 1 : 0 };
}

const makeProjectAgentRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const getConfigRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: ProjectId }),
    Result: ConfigRow,
    execute: ({ projectId }) => sql`
      SELECT
        project_id AS "projectId",
        coordinator_thread_id AS "coordinatorThreadId",
        coordinator_name AS "coordinatorName",
        coordinator_model_selection_json AS "coordinatorModelSelection",
        coordinator_provider_options_json AS "coordinatorProviderOptions",
        worker_routing_json AS "workerRouting",
        limits_json AS "limits",
        capture_enabled AS "captureEnabled",
        enabled,
        automation_id AS "automationId",
        revision,
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        disabled_at AS "disabledAt",
        goal,
        icon,
        coordinator_icon AS "coordinatorIcon",
        coordinator_color AS "coordinatorColor",
        auto_memory_enabled AS "autoMemoryEnabled",
        library_path AS "libraryPath",
        library_remote_url AS "libraryRemoteUrl",
        library_push_on_change AS "libraryPushOnChange",
        paused_at AS "pausedAt",
        archived_at AS "archivedAt",
        paused_automation_ids AS "pausedAutomationIds"
      FROM project_agent_configs
      WHERE project_id = ${projectId}
    `,
  });

  const getConfigByCoordinatorRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: ThreadId }),
    Result: ConfigRow,
    execute: ({ threadId }) => sql`
      SELECT
        project_id AS "projectId",
        coordinator_thread_id AS "coordinatorThreadId",
        coordinator_name AS "coordinatorName",
        coordinator_model_selection_json AS "coordinatorModelSelection",
        coordinator_provider_options_json AS "coordinatorProviderOptions",
        worker_routing_json AS "workerRouting",
        limits_json AS "limits",
        capture_enabled AS "captureEnabled",
        enabled,
        automation_id AS "automationId",
        revision,
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        disabled_at AS "disabledAt",
        goal,
        icon,
        coordinator_icon AS "coordinatorIcon",
        coordinator_color AS "coordinatorColor",
        auto_memory_enabled AS "autoMemoryEnabled",
        library_path AS "libraryPath",
        library_remote_url AS "libraryRemoteUrl",
        library_push_on_change AS "libraryPushOnChange",
        paused_at AS "pausedAt",
        archived_at AS "archivedAt",
        paused_automation_ids AS "pausedAutomationIds"
      FROM project_agent_configs
      WHERE coordinator_thread_id = ${threadId}
    `,
  });

  const insertConfig = SqlSchema.void({
    Request: ConfigRow,
    execute: (row) => sql`
      INSERT INTO project_agent_configs (
        project_id, coordinator_thread_id, coordinator_name,
        coordinator_model_selection_json, coordinator_provider_options_json,
        worker_routing_json, limits_json, capture_enabled, enabled, automation_id,
        revision, created_at, updated_at, disabled_at, goal, icon, auto_memory_enabled,
        coordinator_icon, coordinator_color,
        library_path, library_remote_url, library_push_on_change,
        paused_at, archived_at, paused_automation_ids
      ) VALUES (
        ${row.projectId}, ${row.coordinatorThreadId}, ${row.coordinatorName},
        ${row.coordinatorModelSelection}, ${row.coordinatorProviderOptions},
        ${row.workerRouting}, ${row.limits}, ${row.captureEnabled}, ${row.enabled},
        ${row.automationId}, ${row.revision}, ${row.createdAt}, ${row.updatedAt}, ${row.disabledAt},
        ${row.goal}, ${row.icon}, ${row.autoMemoryEnabled},
        ${row.coordinatorIcon}, ${row.coordinatorColor},
        ${row.libraryPath}, ${row.libraryRemoteUrl}, ${row.libraryPushOnChange},
        ${row.pausedAt}, ${row.archivedAt}, ${row.pausedAutomationIds}
      )
    `,
  });

  const updateConfig = SqlSchema.findOne({
    Request: Schema.Struct({ row: ConfigRow, expectedRevision: Schema.Number }),
    Result: ChangedRow,
    execute: ({ row, expectedRevision }) => sql`
      UPDATE project_agent_configs SET
        coordinator_thread_id = ${row.coordinatorThreadId},
        coordinator_name = ${row.coordinatorName},
        coordinator_model_selection_json = ${row.coordinatorModelSelection},
        coordinator_provider_options_json = ${row.coordinatorProviderOptions},
        worker_routing_json = ${row.workerRouting},
        limits_json = ${row.limits},
        capture_enabled = ${row.captureEnabled},
        enabled = ${row.enabled},
        automation_id = ${row.automationId},
        revision = ${row.revision},
        updated_at = ${row.updatedAt},
        disabled_at = ${row.disabledAt},
        goal = ${row.goal},
        icon = ${row.icon},
        coordinator_icon = ${row.coordinatorIcon},
        coordinator_color = ${row.coordinatorColor},
        auto_memory_enabled = ${row.autoMemoryEnabled},
        library_path = ${row.libraryPath},
        library_remote_url = ${row.libraryRemoteUrl},
        library_push_on_change = ${row.libraryPushOnChange},
        paused_at = ${row.pausedAt},
        archived_at = ${row.archivedAt},
        paused_automation_ids = ${row.pausedAutomationIds}
      WHERE project_id = ${row.projectId} AND revision = ${expectedRevision}
      RETURNING 1 AS changed
    `,
  });

  const getActiveGoalRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: ProjectId }),
    Result: GoalRow,
    execute: ({ projectId }) => sql`
      SELECT
        goal_id AS "id", project_id AS "projectId", objective,
        authorization_source AS "authorizationSource", scope_version AS "scopeVersion",
        acceptance_criteria AS "acceptanceCriteria", limits_json AS "limits", status,
        continuation_count AS "continuationCount", worker_creation_count AS "workerCreationCount",
        authorized_at AS "authorizedAt", revision, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM project_agent_goals
      WHERE project_id = ${projectId} AND status IN ('active', 'paused')
      ORDER BY updated_at DESC, goal_id DESC
      LIMIT 1
    `,
  });

  const getGoalRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ goalId: ProjectGoalId }),
    Result: GoalRow,
    execute: ({ goalId }) => sql`
      SELECT
        goal_id AS "id", project_id AS "projectId", objective,
        authorization_source AS "authorizationSource", scope_version AS "scopeVersion",
        acceptance_criteria AS "acceptanceCriteria", limits_json AS "limits", status,
        continuation_count AS "continuationCount", worker_creation_count AS "workerCreationCount",
        authorized_at AS "authorizedAt", revision, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM project_agent_goals
      WHERE goal_id = ${goalId}
    `,
  });

  const insertGoal = SqlSchema.void({
    Request: GoalRow,
    execute: (row) => sql`
      INSERT INTO project_agent_goals (
        goal_id, project_id, objective, authorization_source, scope_version,
        acceptance_criteria, limits_json, status, continuation_count, worker_creation_count,
        authorized_at, revision, created_at, updated_at
      ) VALUES (
        ${row.id}, ${row.projectId}, ${row.objective}, ${row.authorizationSource}, ${row.scopeVersion},
        ${row.acceptanceCriteria}, ${row.limits}, ${row.status}, ${row.continuationCount},
        ${row.workerCreationCount}, ${row.authorizedAt}, ${row.revision}, ${row.createdAt}, ${row.updatedAt}
      )
    `,
  });

  const updateGoal = SqlSchema.findOne({
    Request: Schema.Struct({ row: GoalRow, expectedRevision: Schema.Number }),
    Result: ChangedRow,
    execute: ({ row, expectedRevision }) => sql`
      UPDATE project_agent_goals SET
        objective = ${row.objective},
        scope_version = ${row.scopeVersion},
        acceptance_criteria = ${row.acceptanceCriteria},
        limits_json = ${row.limits},
        status = ${row.status},
        continuation_count = ${row.continuationCount},
        worker_creation_count = ${row.workerCreationCount},
        revision = ${row.revision},
        updated_at = ${row.updatedAt}
      WHERE goal_id = ${row.id} AND revision = ${expectedRevision}
      RETURNING changes() AS changed
    `,
  });

  const getTaskRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: ProjectTaskId }),
    Result: TaskRow,
    execute: ({ taskId }) => sql`
      SELECT
        task_id AS "id", project_id AS "projectId", goal_id AS "goalId", title, description,
        acceptance_criteria AS "acceptanceCriteria", status,
        assigned_thread_id AS "assignedThreadId", repair_count AS "repairCount",
        archived_at AS "archivedAt", revision, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM project_agent_tasks
      WHERE task_id = ${taskId}
    `,
  });

  const getTaskByThreadRow = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: ThreadId }),
    Result: TaskRow,
    execute: ({ threadId }) => sql`
      SELECT
        task_id AS "id", project_id AS "projectId", goal_id AS "goalId", title, description,
        acceptance_criteria AS "acceptanceCriteria", status,
        assigned_thread_id AS "assignedThreadId", repair_count AS "repairCount",
        archived_at AS "archivedAt", revision, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM project_agent_tasks
      WHERE assigned_thread_id = ${threadId}
      ORDER BY updated_at DESC
      LIMIT 1
    `,
  });

  const insertTask = SqlSchema.void({
    Request: TaskRow,
    execute: (row) => sql`
      INSERT INTO project_agent_tasks (
        task_id, project_id, goal_id, title, description, acceptance_criteria, status,
        assigned_thread_id, repair_count, archived_at, revision, created_at, updated_at
      ) VALUES (
        ${row.id}, ${row.projectId}, ${row.goalId}, ${row.title}, ${row.description},
        ${row.acceptanceCriteria}, ${row.status}, ${row.assignedThreadId}, ${row.repairCount},
        ${row.archivedAt}, ${row.revision}, ${row.createdAt}, ${row.updatedAt}
      )
    `,
  });

  const updateTask = SqlSchema.findOne({
    Request: Schema.Struct({ row: TaskRow, expectedRevision: Schema.Number }),
    Result: ChangedRow,
    execute: ({ row, expectedRevision }) => sql`
      UPDATE project_agent_tasks SET
        title = ${row.title},
        description = ${row.description},
        acceptance_criteria = ${row.acceptanceCriteria},
        status = ${row.status},
        assigned_thread_id = ${row.assignedThreadId},
        repair_count = ${row.repairCount},
        archived_at = ${row.archivedAt},
        revision = ${row.revision},
        updated_at = ${row.updatedAt}
      WHERE task_id = ${row.id} AND revision = ${expectedRevision}
      RETURNING changes() AS changed
    `,
  });

  const replaceDependencies = (
    taskId: ProjectTaskId,
    projectId: ProjectId,
    dependsOn: ReadonlyArray<ProjectTaskId>,
  ) =>
    Effect.gen(function* () {
      yield* sql`DELETE FROM project_agent_task_dependencies WHERE task_id = ${taskId}`.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.replaceDependencies:delete")),
      );
      for (const dependsOnTaskId of dependsOn) {
        yield* sql`
          INSERT INTO project_agent_task_dependencies (task_id, depends_on_task_id, project_id)
          VALUES (${taskId}, ${dependsOnTaskId}, ${projectId})
        `.pipe(
          Effect.mapError(
            toPersistenceSqlError("ProjectAgentRepository.replaceDependencies:insert"),
          ),
        );
      }
    });

  const listDependencyRows = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: ProjectId }),
    Result: DependencyRow,
    execute: ({ projectId }) => sql`
      SELECT task_id AS "taskId", depends_on_task_id AS "dependsOnTaskId"
      FROM project_agent_task_dependencies
      WHERE project_id = ${projectId}
    `,
  });

  const listTaskDependencies = SqlSchema.findAll({
    Request: Schema.Struct({ taskId: ProjectTaskId }),
    Result: Schema.Struct({ dependsOnTaskId: ProjectTaskId }),
    execute: ({ taskId }) => sql`
      SELECT depends_on_task_id AS "dependsOnTaskId"
      FROM project_agent_task_dependencies
      WHERE task_id = ${taskId}
    `,
  });

  const withTaskDeps = (row: typeof TaskRow.Type) =>
    listTaskDependencies({ taskId: row.id }).pipe(
      Effect.map(
        (deps): ProjectTask => ({
          ...row,
          dependsOnTaskIds: deps.map((dep) => dep.dependsOnTaskId),
        }),
      ),
      Effect.mapError(toPersistenceSqlOrDecodeError("ProjectAgentRepository.taskDeps", "taskDeps")),
    );

  const listLinkedIds = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: ProjectId }),
    Result: Schema.Struct({ linkedProjectId: ProjectId }),
    execute: ({ projectId }) => sql`
      SELECT linked_project_id AS "linkedProjectId"
      FROM project_agent_linked_projects
      WHERE project_id = ${projectId}
    `,
  });

  const listAllLinkedIds = SqlSchema.findAll({
    Request: Schema.Struct({}),
    Result: Schema.Struct({ projectId: ProjectId, linkedProjectId: ProjectId }),
    execute: () => sql`
      SELECT project_id AS "projectId", linked_project_id AS "linkedProjectId"
      FROM project_agent_linked_projects
    `,
  });

  const withLinkedIds = (config: ProjectAgentConfig) =>
    listLinkedIds({ projectId: config.projectId }).pipe(
      Effect.map((rows) => ({
        ...config,
        linkedProjectIds: rows.map((row) => row.linkedProjectId),
      })),
      Effect.mapError(
        toPersistenceSqlOrDecodeError("ProjectAgentRepository.linkedProjects", "linked"),
      ),
    );

  const toConfigRow = (config: ProjectAgentConfig): typeof ConfigRow.Type => ({
    projectId: config.projectId,
    coordinatorThreadId: config.coordinatorThreadId,
    coordinatorName: config.coordinatorName,
    coordinatorModelSelection: config.coordinatorModelSelection,
    coordinatorProviderOptions: config.coordinatorProviderOptions ?? null,
    workerRouting: config.workerRouting ?? null,
    limits: config.limits,
    captureEnabled: config.captureEnabled ? 1 : 0,
    enabled: config.enabled ? 1 : 0,
    automationId: config.automationId,
    revision: config.revision,
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
    disabledAt: config.disabledAt,
    goal: config.goal ?? null,
    icon: config.icon ?? null,
    coordinatorIcon: config.coordinatorIcon ?? null,
    coordinatorColor: config.coordinatorColor ?? null,
    autoMemoryEnabled: config.autoMemoryEnabled ? 1 : 0,
    libraryPath: config.libraryPath ?? null,
    libraryRemoteUrl: config.libraryRemoteUrl ?? null,
    libraryPushOnChange: config.libraryPushOnChange ? 1 : 0,
    pausedAt: config.pausedAt ?? null,
    archivedAt: config.archivedAt ?? null,
    pausedAutomationIds: config.pausedAutomationIds ?? [],
  });

  const revisionMismatch = (operation: string) =>
    new (class extends Error {
      override readonly message = `${operation}: revision mismatch`;
    })();

  const impl: ProjectAgentRepositoryShape = {
    getConfig: (projectId) =>
      getConfigRow({ projectId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.getConfig", "config"),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none()),
            onSome: (row) => withLinkedIds(toConfig(row)).pipe(Effect.map(Option.some)),
          }),
        ),
      ),
    listConfigs: () =>
      SqlSchema.findAll({
        Request: Schema.Struct({}),
        Result: ConfigRow,
        execute: () => sql`
          SELECT
            project_id AS "projectId",
            coordinator_thread_id AS "coordinatorThreadId",
            coordinator_name AS "coordinatorName",
            coordinator_model_selection_json AS "coordinatorModelSelection",
            coordinator_provider_options_json AS "coordinatorProviderOptions",
            worker_routing_json AS "workerRouting",
            limits_json AS "limits",
            capture_enabled AS "captureEnabled",
            enabled,
            automation_id AS "automationId",
            revision,
            created_at AS "createdAt",
            updated_at AS "updatedAt",
            disabled_at AS "disabledAt",
            goal,
            icon,
            coordinator_icon AS "coordinatorIcon",
            coordinator_color AS "coordinatorColor",
            auto_memory_enabled AS "autoMemoryEnabled",
            library_path AS "libraryPath",
            library_remote_url AS "libraryRemoteUrl",
            library_push_on_change AS "libraryPushOnChange",
            paused_at AS "pausedAt",
            archived_at AS "archivedAt",
            paused_automation_ids AS "pausedAutomationIds"
          FROM project_agent_configs
        `,
      })({}).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.listConfigs", "config"),
        ),
        Effect.flatMap((rows) => {
          if (rows.length === 0) {
            return Effect.succeed<ReadonlyArray<ProjectAgentConfig>>([]);
          }
          return listAllLinkedIds({}).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError("ProjectAgentRepository.linkedProjects", "linked"),
            ),
            Effect.map((links) => {
              const linkedByProject = new Map<ProjectId, Array<ProjectId>>();
              for (const link of links) {
                const existing = linkedByProject.get(link.projectId);
                if (existing) {
                  existing.push(link.linkedProjectId);
                } else {
                  linkedByProject.set(link.projectId, [link.linkedProjectId]);
                }
              }
              return rows.map((row) => ({
                ...toConfig(row),
                linkedProjectIds: linkedByProject.get(row.projectId) ?? [],
              }));
            }),
          );
        }),
      ),
    listSummaries: () =>
      Effect.gen(function* () {
        const rows = yield* SqlSchema.findAll({
          Request: Schema.Struct({}),
          Result: SummaryRow,
          execute: () => sql`
            SELECT
              c.project_id AS "projectId",
              c.coordinator_name AS "coordinatorName",
              c.coordinator_thread_id AS "coordinatorThreadId",
              c.coordinator_icon AS "coordinatorIcon",
              c.coordinator_color AS "coordinatorColor",
              c.revision AS "revision",
              c.paused_at AS "pausedAt",
              c.archived_at AS "archivedAt",
              g.status AS "goalStatus",
              c.goal AS "goal",
              dh.content_hash AS "instructionsHash"
            FROM project_agent_configs c
            LEFT JOIN project_agent_goals g
              ON g.project_id = c.project_id
              AND g.status IN ('active', 'paused')
            LEFT JOIN project_agent_document_heads dh
              ON dh.project_id = c.project_id
              AND dh.logical_path = 'instructions.md'
          `,
        })({}).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError("ProjectAgentRepository.listSummaries", "summary"),
          ),
        );
        // Member rows come from live records only: a finished task's worker
        // belongs in the Overview's Resolved section, not counted under the
        // group forever; the index leg already carries its own visibility
        // flags.
        const memberRows = yield* sql`
          SELECT project_id, thread_id FROM project_agent_thread_index
            WHERE excluded = 0 AND archived = 0
          UNION
          SELECT project_id, assigned_thread_id FROM project_agent_tasks
            WHERE assigned_thread_id IS NOT NULL
              AND archived_at IS NULL
              AND status IN ('planned', 'ready', 'running', 'blocked', 'review')
        `.pipe(
          Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listSummaries.members")),
        );
        const linkedRows = yield* sql`
          SELECT project_id, linked_project_id FROM project_agent_linked_projects
        `.pipe(
          Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listSummaries.linked")),
        );
        const memberIdsByProject = new Map<string, string[]>();
        for (const row of memberRows) {
          const projectId = String(row.project_id);
          const threadId = String(row.thread_id);
          const list = memberIdsByProject.get(projectId);
          if (list) {
            if (!list.includes(threadId)) list.push(threadId);
          } else {
            memberIdsByProject.set(projectId, [threadId]);
          }
        }
        const linkedIdsByProject = new Map<string, string[]>();
        for (const row of linkedRows) {
          const projectId = String(row.project_id);
          const list = linkedIdsByProject.get(projectId);
          const linkedId = String(row.linked_project_id);
          if (list) {
            if (!list.includes(linkedId)) list.push(linkedId);
          } else {
            linkedIdsByProject.set(projectId, [linkedId]);
          }
        }
        return rows.map(
          (row): ProjectAgentConfigSummaryRow => ({
            projectId: row.projectId,
            coordinatorName: row.coordinatorName,
            coordinatorThreadId: row.coordinatorThreadId,
            coordinatorIcon: row.coordinatorIcon,
            coordinatorColor: row.coordinatorColor,
            revision: row.revision,
            goalStatus: row.goalStatus,
            goal: row.goal,
            pausedAt: row.pausedAt,
            archivedAt: row.archivedAt,
            memberThreadIds: (memberIdsByProject.get(row.projectId) ?? []).map((id) =>
              ThreadId.makeUnsafe(id),
            ),
            linkedProjectIds: (linkedIdsByProject.get(row.projectId) ?? []).map((id) =>
              ProjectId.makeUnsafe(id),
            ),
            instructionsHash: row.instructionsHash,
          }),
        );
      }),
    listLinkedProjectIds: (projectId) =>
      listLinkedIds({ projectId }).pipe(
        Effect.map((rows) => rows.map((row) => row.linkedProjectId)),
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.listLinkedProjectIds", "linked"),
        ),
      ),
    linkProject: (input) =>
      sql`
        INSERT INTO project_agent_linked_projects (project_id, linked_project_id, created_at)
        VALUES (${input.projectId}, ${input.linkedProjectId}, ${input.createdAt})
        ON CONFLICT (project_id, linked_project_id) DO NOTHING
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.linkProject")),
        Effect.asVoid,
      ),
    unlinkProject: (input) =>
      sql`
        DELETE FROM project_agent_linked_projects
        WHERE project_id = ${input.projectId} AND linked_project_id = ${input.linkedProjectId}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.unlinkProject")),
        Effect.asVoid,
      ),
    getConfigByCoordinatorThread: (threadId) =>
      getConfigByCoordinatorRow({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectAgentRepository.getConfigByCoordinatorThread",
            "config",
          ),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none()),
            onSome: (row) => withLinkedIds(toConfig(row)).pipe(Effect.map(Option.some)),
          }),
        ),
      ),
    saveConfig: (config, expectedRevision) => {
      const row = toConfigRow(config);
      if (expectedRevision === null) {
        return insertConfig(row).pipe(
          Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveConfig:insert")),
          Effect.as(config),
        );
      }
      return updateConfig({ row, expectedRevision }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.saveConfig:update", "changed"),
        ),
        Effect.flatMap((result) =>
          result.changed === 1
            ? Effect.succeed(config)
            : Effect.fail(
                toPersistenceSqlError("ProjectAgentRepository.saveConfig")(
                  revisionMismatch("config"),
                ),
              ),
        ),
      );
    },
    getActiveGoal: (projectId) =>
      getActiveGoalRow({ projectId }).pipe(
        Effect.map(Option.map(toGoal)),
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.getActiveGoal", "goal"),
        ),
      ),
    getGoal: (goalId) =>
      getGoalRow({ goalId }).pipe(
        Effect.map(Option.map(toGoal)),
        Effect.mapError(toPersistenceSqlOrDecodeError("ProjectAgentRepository.getGoal", "goal")),
      ),
    saveGoal: (goal, expectedRevision) => {
      if (expectedRevision === null) {
        return insertGoal(goal).pipe(
          Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveGoal:insert")),
          Effect.as(goal),
        );
      }
      return updateGoal({ row: goal, expectedRevision }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.saveGoal:update", "changed"),
        ),
        Effect.flatMap((result) =>
          result.changed === 1
            ? Effect.succeed(goal)
            : Effect.fail(
                toPersistenceSqlError("ProjectAgentRepository.saveGoal")(revisionMismatch("goal")),
              ),
        ),
      );
    },
    listTasks: (input) =>
      Effect.gen(function* () {
        const rows = yield* sql<typeof TaskRow.Type>`
          SELECT
            task_id AS "id", project_id AS "projectId", goal_id AS "goalId", title, description,
            acceptance_criteria AS "acceptanceCriteria", status,
            assigned_thread_id AS "assignedThreadId", repair_count AS "repairCount",
            archived_at AS "archivedAt", revision, created_at AS "createdAt", updated_at AS "updatedAt"
          FROM project_agent_tasks
          WHERE project_id = ${input.projectId}
            AND (${input.goalId ?? null} IS NULL OR goal_id = ${input.goalId ?? null})
            AND (${input.includeArchived ? 1 : 0} = 1 OR archived_at IS NULL)
            AND (
              ${input.cursor?.createdAt ?? null} IS NULL
              OR created_at < ${input.cursor?.createdAt ?? ""}
              OR (created_at = ${input.cursor?.createdAt ?? ""} AND task_id < ${input.cursor?.id ?? ""})
            )
          ORDER BY created_at DESC, task_id DESC
          LIMIT ${input.limit}
        `.pipe(Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listTasks")));
        const decoded = yield* Effect.forEach(rows, (row) =>
          Schema.decodeUnknownEffect(TaskRow)(row).pipe(
            Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.listTasks")),
            Effect.flatMap(withTaskDeps),
          ),
        );
        return decoded;
      }),
    getTask: (taskId) =>
      getTaskRow({ taskId }).pipe(
        Effect.flatMap((option) =>
          Option.match(option, {
            onNone: () => Effect.succeed(Option.none<ProjectTask>()),
            onSome: (row) => withTaskDeps(row).pipe(Effect.map(Option.some)),
          }),
        ),
        Effect.mapError(toPersistenceSqlOrDecodeError("ProjectAgentRepository.getTask", "task")),
      ),
    saveTask: (task, expectedRevision) => {
      const row: typeof TaskRow.Type = {
        id: task.id,
        projectId: task.projectId,
        goalId: task.goalId,
        title: task.title,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        status: task.status,
        assignedThreadId: task.assignedThreadId,
        repairCount: task.repairCount,
        archivedAt: task.archivedAt,
        revision: task.revision,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      };
      const persistDeps = replaceDependencies(task.id, task.projectId, task.dependsOnTaskIds);
      if (expectedRevision === null) {
        return insertTask(row).pipe(
          Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveTask:insert")),
          Effect.andThen(persistDeps),
          Effect.as(task),
        );
      }
      return updateTask({ row, expectedRevision }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.saveTask:update", "changed"),
        ),
        Effect.flatMap((result) =>
          result.changed === 1
            ? persistDeps.pipe(Effect.as(task))
            : Effect.fail(
                toPersistenceSqlError("ProjectAgentRepository.saveTask")(revisionMismatch("task")),
              ),
        ),
      );
    },
    listTaskEdges: (projectId) =>
      listDependencyRows({ projectId }).pipe(
        Effect.map((rows) => {
          const edges = new Map<ProjectTaskId, ProjectTaskId[]>();
          for (const row of rows) {
            const current = edges.get(row.taskId) ?? [];
            current.push(row.dependsOnTaskId);
            edges.set(row.taskId, current);
          }
          return edges as ReadonlyMap<ProjectTaskId, ReadonlyArray<ProjectTaskId>>;
        }),
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.listTaskEdges", "deps"),
        ),
      ),
    saveAttempt: (attempt) =>
      sql`
        INSERT INTO project_agent_task_attempts (
          attempt_id, project_id, task_id, worker_thread_id, gateway_operation_id, request_id,
          attempt_number, outcome, error, created_at, finished_at
        ) VALUES (
          ${attempt.id}, ${attempt.projectId}, ${attempt.taskId}, ${attempt.workerThreadId},
          ${attempt.gatewayOperationId}, ${attempt.requestId}, ${attempt.attemptNumber},
          ${attempt.outcome}, ${attempt.error}, ${attempt.createdAt}, ${attempt.finishedAt}
        )
        ON CONFLICT (request_id) DO UPDATE SET
          outcome = excluded.outcome,
          error = excluded.error,
          finished_at = excluded.finished_at
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveAttempt")),
        Effect.as(attempt),
      ),
    getAttemptByRequestId: (requestId) =>
      sql<ProjectTaskAttempt>`
        SELECT
          attempt_id AS "id", project_id AS "projectId", task_id AS "taskId",
          worker_thread_id AS "workerThreadId", gateway_operation_id AS "gatewayOperationId",
          request_id AS "requestId", attempt_number AS "attemptNumber", outcome, error,
          created_at AS "createdAt", finished_at AS "finishedAt"
        FROM project_agent_task_attempts
        WHERE request_id = ${requestId}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getAttemptByRequestId")),
        Effect.flatMap((rows) =>
          rows[0]
            ? Schema.decodeUnknownEffect(ProjectTaskAttempt)(rows[0]).pipe(
                Effect.map(Option.some),
                Effect.mapError(
                  toPersistenceDecodeError("ProjectAgentRepository.getAttemptByRequestId"),
                ),
              )
            : Effect.succeed(Option.none()),
        ),
      ),
    listAttemptsForTask: (taskId) =>
      sql<ProjectTaskAttempt>`
        SELECT
          attempt_id AS "id", project_id AS "projectId", task_id AS "taskId",
          worker_thread_id AS "workerThreadId", gateway_operation_id AS "gatewayOperationId",
          request_id AS "requestId", attempt_number AS "attemptNumber", outcome, error,
          created_at AS "createdAt", finished_at AS "finishedAt"
        FROM project_agent_task_attempts
        WHERE task_id = ${taskId}
        ORDER BY attempt_number DESC
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listAttemptsForTask")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            Schema.decodeUnknownEffect(ProjectTaskAttempt)(row).pipe(
              Effect.mapError(
                toPersistenceDecodeError("ProjectAgentRepository.listAttemptsForTask"),
              ),
            ),
          ),
        ),
      ),
    saveEvidence: (evidence) =>
      sql`
        INSERT INTO project_agent_evidence (
          evidence_id, project_id, task_id, attempt_id, kind, classification, author_kind,
          author_thread_id, source_thread_id, source_message_id, source_turn_id, summary, created_at
        ) VALUES (
          ${evidence.id}, ${evidence.projectId}, ${evidence.taskId}, ${evidence.attemptId},
          ${evidence.kind}, ${evidence.classification}, ${evidence.authorKind},
          ${evidence.authorThreadId}, ${evidence.sourceThreadId}, ${evidence.sourceMessageId},
          ${evidence.sourceTurnId}, ${evidence.summary}, ${evidence.createdAt}
        )
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveEvidence")),
        Effect.as(evidence),
      ),
    listEvidenceForTask: (taskId) =>
      sql<ProjectEvidence>`
        SELECT
          evidence_id AS "id", project_id AS "projectId", task_id AS "taskId", attempt_id AS "attemptId",
          kind, classification, author_kind AS "authorKind", author_thread_id AS "authorThreadId",
          source_thread_id AS "sourceThreadId", source_message_id AS "sourceMessageId",
          source_turn_id AS "sourceTurnId", summary, created_at AS "createdAt"
        FROM project_agent_evidence
        WHERE task_id = ${taskId}
        ORDER BY created_at DESC
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listEvidenceForTask")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            Schema.decodeUnknownEffect(ProjectEvidence)(row).pipe(
              Effect.mapError(
                toPersistenceDecodeError("ProjectAgentRepository.listEvidenceForTask"),
              ),
            ),
          ),
        ),
      ),
    getDocumentHead: (projectId, logicalPath) =>
      sql<Record<string, unknown>>`
        SELECT
          project_id AS "projectId", logical_path AS "logicalPath", revision,
          content_hash AS "contentHash", disk_hash AS "diskHash",
          conflict_pending AS "conflictPending", updated_at AS "updatedAt"
        FROM project_agent_document_heads
        WHERE project_id = ${projectId} AND logical_path = ${logicalPath}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getDocumentHead")),
        Effect.flatMap((rows) => {
          const row = rows[0];
          if (!row) return Effect.succeed(Option.none());
          return Schema.decodeUnknownEffect(ProjectDocumentHead)({
            ...row,
            conflictPending: row.conflictPending === true || row.conflictPending === 1,
          }).pipe(
            Effect.map(Option.some),
            Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.getDocumentHead")),
          );
        }),
      ),
    listDocumentHeads: (projectId) =>
      sql<Record<string, unknown>>`
        SELECT
          project_id AS "projectId", logical_path AS "logicalPath", revision,
          content_hash AS "contentHash", disk_hash AS "diskHash",
          conflict_pending AS "conflictPending", updated_at AS "updatedAt"
        FROM project_agent_document_heads
        WHERE project_id = ${projectId}
        ORDER BY logical_path ASC
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listDocumentHeads")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            Schema.decodeUnknownEffect(ProjectDocumentHead)({
              ...row,
              conflictPending: row.conflictPending === true || row.conflictPending === 1,
            }).pipe(
              Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.listDocumentHeads")),
            ),
          ),
        ),
      ),
    readDocumentRevision: (input) =>
      sql<Record<string, unknown>>`
        SELECT
          revision_id AS "id", project_id AS "projectId", logical_path AS "logicalPath", revision,
          content, content_hash AS "contentHash", author_kind AS "authorKind",
          author_thread_id AS "authorThreadId", sources_json AS "sources", created_at AS "createdAt"
        FROM project_agent_documents
        WHERE project_id = ${input.projectId}
          AND logical_path = ${input.logicalPath}
          AND (${input.revision ?? null} IS NULL OR revision = ${input.revision ?? 0})
        ORDER BY revision DESC
        LIMIT 1
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.readDocumentRevision")),
        Effect.flatMap((rows) => {
          const row = rows[0];
          if (!row) return Effect.succeed(Option.none());
          const sources = typeof row.sources === "string" ? JSON.parse(row.sources) : row.sources;
          return Schema.decodeUnknownEffect(ProjectDocumentRevision)({
            ...row,
            sources,
          }).pipe(
            Effect.map(Option.some),
            Effect.mapError(
              toPersistenceDecodeError("ProjectAgentRepository.readDocumentRevision"),
            ),
          );
        }),
      ),
    listDocumentHistory: (input) =>
      sql<Pick<ProjectDocumentRevision, "revision" | "contentHash" | "authorKind" | "createdAt">>`
        SELECT revision, content_hash AS "contentHash", author_kind AS "authorKind", created_at AS "createdAt"
        FROM project_agent_documents
        WHERE project_id = ${input.projectId} AND logical_path = ${input.logicalPath}
        ORDER BY revision DESC
        LIMIT 50
      `.pipe(Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listDocumentHistory"))),
    writeDocument: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const { revision, expectedRevision } = input;
            if (expectedRevision !== null && expectedRevision !== revision.revision - 1) {
              return yield* Effect.fail(revisionMismatch("document"));
            }
            if (expectedRevision !== null) {
              const head = yield* impl.getDocumentHead(revision.projectId, revision.logicalPath);
              if (Option.isNone(head) || head.value.revision !== expectedRevision) {
                return yield* Effect.fail(revisionMismatch("document"));
              }
            }
            yield* sql`
              INSERT INTO project_agent_documents (
                revision_id, project_id, logical_path, revision, content, content_hash,
                author_kind, author_thread_id, sources_json, created_at
              ) VALUES (
                ${revision.id}, ${revision.projectId}, ${revision.logicalPath}, ${revision.revision},
                ${revision.content}, ${revision.contentHash}, ${revision.authorKind},
                ${revision.authorThreadId}, ${JSON.stringify(revision.sources)}, ${revision.createdAt}
              )
            `;
            yield* sql`
              INSERT INTO project_agent_document_heads (
                project_id, logical_path, revision, content_hash, disk_hash, conflict_pending, updated_at
              ) VALUES (
                ${revision.projectId}, ${revision.logicalPath}, ${revision.revision}, ${revision.contentHash},
                ${input.diskHash ?? revision.contentHash}, ${input.conflictPending ? 1 : 0}, ${revision.createdAt}
              )
              ON CONFLICT (project_id, logical_path) DO UPDATE SET
                revision = excluded.revision,
                content_hash = excluded.content_hash,
                disk_hash = excluded.disk_hash,
                conflict_pending = excluded.conflict_pending,
                updated_at = excluded.updated_at
            `;
            return revision;
          }),
        )
        .pipe(
          Effect.mapError((cause) => {
            const detail = cause instanceof Error ? cause.message : String(cause);
            const isConflict =
              detail.includes("revision mismatch") || /unique constraint failed/i.test(detail);
            return toPersistenceSqlError("ProjectAgentRepository.writeDocument")(
              isConflict
                ? revisionMismatch("document")
                : cause instanceof Error
                  ? cause
                  : new Error(detail),
            );
          }),
        ),
    markDocumentDiskSynced: (input) =>
      sql`
        UPDATE project_agent_document_heads
        SET disk_hash = ${input.diskHash}, updated_at = ${new Date().toISOString()}
        WHERE project_id = ${input.projectId} AND logical_path = ${input.logicalPath}
      `.pipe(
        Effect.asVoid,
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.markDocumentDiskSynced")),
      ),
    deleteDocument: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              DELETE FROM project_agent_documents
              WHERE project_id = ${input.projectId} AND logical_path = ${input.logicalPath}
            `;
            yield* sql`
              DELETE FROM project_agent_document_heads
              WHERE project_id = ${input.projectId} AND logical_path = ${input.logicalPath}
            `;
          }),
        )
        .pipe(Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.deleteDocument"))),
    deleteProjectData: (projectId) =>
      sql
        .withTransaction(
          Effect.forEach(
            [
              // Referencing tables first: goals FK to configs, tasks FK to
              // goals, attempts FK to tasks — parents are deleted last.
              "project_agent_task_dependencies",
              "project_agent_task_attempts",
              "project_agent_evidence",
              "project_agent_managed_workers",
              "project_agent_tasks",
              "project_agent_goals",
              "project_agent_documents",
              "project_agent_document_heads",
              "project_agent_activity",
              "project_agent_digests",
              "project_agent_event_inbox",
              "project_agent_cursors",
              "project_agent_thread_index",
              "project_agent_linked_projects",
              "project_agent_receipts",
              "project_agent_configs",
            ] as const,
            (table) =>
              sql
                .unsafe(`DELETE FROM ${table} WHERE project_id = ?`, [projectId])
                .pipe(
                  Effect.mapError(
                    toPersistenceSqlError(`ProjectAgentRepository.deleteProjectData:${table}`),
                  ),
                ),
            { discard: true },
          ),
        )
        .pipe(Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.deleteProjectData"))),
    readDocumentRevisions: (input) =>
      (input.logicalPaths.length === 0
        ? Effect.succeed<ReadonlyArray<Record<string, unknown>>>([])
        : sql<Record<string, unknown>>`
          SELECT
            revision_id AS "id", project_id AS "projectId", logical_path AS "logicalPath", revision,
            content, content_hash AS "contentHash", author_kind AS "authorKind",
            author_thread_id AS "authorThreadId", sources_json AS "sources", created_at AS "createdAt"
          FROM project_agent_documents d
          WHERE d.project_id = ${input.projectId}
            AND d.logical_path IN ${sql.in(input.logicalPaths)}
            AND d.revision = (
              SELECT MAX(revision) FROM project_agent_documents
              WHERE project_id = d.project_id AND logical_path = d.logical_path
            )
        `.pipe(
            Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.readDocumentRevisions")),
          )
      ).pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => {
            const sources = typeof row.sources === "string" ? JSON.parse(row.sources) : row.sources;
            return Schema.decodeUnknownEffect(ProjectDocumentRevision)({
              ...row,
              sources,
            }).pipe(
              Effect.mapError(
                toPersistenceDecodeError("ProjectAgentRepository.readDocumentRevisions"),
              ),
            );
          }),
        ),
      ),
    appendActivity: (activity) =>
      sql<{ readonly sequence: number }>`
        INSERT INTO project_agent_activity (
          activity_id, project_id, sequence, kind, actor_kind, actor_thread_id, goal_id, task_id,
          source_json, summary, created_at
        )
        SELECT
          ${activity.id}, ${activity.projectId},
          COALESCE(
            (SELECT MAX(sequence) FROM project_agent_activity WHERE project_id = ${activity.projectId}),
            0
          ) + 1,
          ${activity.kind}, ${activity.actorKind}, ${activity.actorThreadId}, ${activity.goalId},
          ${activity.taskId}, ${JSON.stringify(activity.source)}, ${activity.summary},
          ${activity.createdAt}
        RETURNING sequence
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.appendActivity")),
        Effect.map((rows): ProjectActivity => ({ ...activity, sequence: rows[0]?.sequence ?? 0 })),
      ),
    listActivity: (input) =>
      sql<Record<string, unknown>>`
        SELECT
          activity_id AS "id", project_id AS "projectId", sequence, kind,
          actor_kind AS "actorKind", actor_thread_id AS "actorThreadId",
          goal_id AS "goalId", task_id AS "taskId", source_json AS "source",
          summary, created_at AS "createdAt"
        FROM project_agent_activity
        WHERE project_id = ${input.projectId}
          AND (
            (${input.cursor?.sequence ?? null} IS NOT NULL AND sequence < ${input.cursor?.sequence ?? 0})
            OR (
              ${input.cursor?.sequence ?? null} IS NULL
              AND (
                ${input.cursor?.createdAt ?? null} IS NULL
                OR created_at < ${input.cursor?.createdAt ?? ""}
                OR (created_at = ${input.cursor?.createdAt ?? ""} AND activity_id < ${input.cursor?.id ?? ""})
              )
            )
          )
        ORDER BY sequence DESC
        LIMIT ${input.limit}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listActivity")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => {
            const source = typeof row.source === "string" ? JSON.parse(row.source) : row.source;
            return Schema.decodeUnknownEffect(ProjectActivity)({
              ...row,
              source,
            }).pipe(
              Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.listActivity")),
            );
          }),
        ),
      ),
    resetInterruptedDigests: () =>
      sql<{ readonly reset: number }>`
        UPDATE project_agent_digests
        SET generation_state = 'failed',
            last_error = 'Digest generation was interrupted by a restart.'
        WHERE generation_state = 'running'
        RETURNING 1 AS reset
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.resetInterruptedDigests")),
        Effect.map((rows) => rows.length),
      ),
    getDigest: (projectId) =>
      sql<Record<string, unknown>>`
        SELECT
          project_id AS "projectId", summary, focus_items_json AS "focusItems",
          coverage_from_sequence AS "coverageFromSequence", coverage_to_sequence AS "coverageToSequence",
          historical_coverage AS "historicalCoverage", summarized_thread_count AS "summarizedThreadCount",
          pending_thread_count AS "pendingThreadCount", generation_state AS "generationState",
          generated_at AS "generatedAt", last_good_at AS "lastGoodAt", last_error AS "lastError"
        FROM project_agent_digests
        WHERE project_id = ${projectId}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getDigest")),
        Effect.flatMap((rows) => {
          const row = rows[0];
          if (!row) return Effect.succeed(Option.none());
          const focusItems =
            typeof row.focusItems === "string" ? JSON.parse(row.focusItems) : row.focusItems;
          const lastError =
            typeof row.lastError === "string" ? normalizeDigestError(row.lastError) : row.lastError;
          return Schema.decodeUnknownEffect(ProjectDigest)({ ...row, focusItems, lastError }).pipe(
            Effect.map(Option.some),
            Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.getDigest")),
          );
        }),
      ),
    saveDigest: (digest) =>
      sql`
        INSERT INTO project_agent_digests (
          project_id, summary, focus_items_json, coverage_from_sequence, coverage_to_sequence,
          historical_coverage, summarized_thread_count, pending_thread_count, generation_state,
          generated_at, last_good_at, last_error, pinned_focus_json
        ) VALUES (
          ${digest.projectId}, ${digest.summary}, ${JSON.stringify(digest.focusItems)},
          ${digest.coverageFromSequence}, ${digest.coverageToSequence}, ${digest.historicalCoverage},
          ${digest.summarizedThreadCount}, ${digest.pendingThreadCount}, ${digest.generationState},
          ${digest.generatedAt}, ${digest.lastGoodAt}, ${digest.lastError},
          ${JSON.stringify(digest.focusItems.filter((item) => item.pinned))}
        )
        ON CONFLICT (project_id) DO UPDATE SET
          summary = excluded.summary,
          focus_items_json = excluded.focus_items_json,
          coverage_from_sequence = excluded.coverage_from_sequence,
          coverage_to_sequence = excluded.coverage_to_sequence,
          historical_coverage = excluded.historical_coverage,
          summarized_thread_count = excluded.summarized_thread_count,
          pending_thread_count = excluded.pending_thread_count,
          generation_state = excluded.generation_state,
          generated_at = excluded.generated_at,
          last_good_at = excluded.last_good_at,
          last_error = excluded.last_error,
          pinned_focus_json = excluded.pinned_focus_json
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveDigest")),
        Effect.as(digest),
      ),
    upsertThreadIndex: (entry) =>
      sql`
        INSERT INTO project_agent_thread_index (
          project_id, thread_id, excluded, archived, summary_status, last_updated_at, last_summarized_at
        ) VALUES (
          ${entry.projectId}, ${entry.threadId}, ${entry.excluded ? 1 : 0}, ${entry.archived ? 1 : 0},
          ${entry.summaryStatus}, ${entry.lastUpdatedAt}, ${entry.lastSummarizedAt}
        )
        ON CONFLICT (project_id, thread_id) DO UPDATE SET
          excluded = excluded.excluded,
          archived = excluded.archived,
          summary_status = excluded.summary_status,
          last_updated_at = excluded.last_updated_at,
          last_summarized_at = excluded.last_summarized_at
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.upsertThreadIndex")),
        Effect.asVoid,
      ),
    listThreadIndex: (projectId) =>
      sql<Record<string, unknown>>`
        SELECT
          project_id AS "projectId", thread_id AS "threadId", excluded, archived,
          summary_status AS "summaryStatus", last_updated_at AS "lastUpdatedAt",
          last_summarized_at AS "lastSummarizedAt"
        FROM project_agent_thread_index
        WHERE project_id = ${projectId}
        ORDER BY last_updated_at DESC
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listThreadIndex")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            Schema.decodeUnknownEffect(ProjectThreadIndexEntry)({
              ...row,
              excluded: row.excluded === 1 || row.excluded === true,
              archived: row.archived === 1 || row.archived === true,
            }).pipe(
              Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.listThreadIndex")),
            ),
          ),
        ),
      ),
    // Some providers continue in a fresh native turn after the initial Hub
    // settlement. Reconcile the committed publication with a confirmed end of
    // the delivering turn; a provisional diff or a file on disk is insufficient.
    enqueueLateLibraryHandbacks: (projectId, now) =>
      sql`
        WITH deliveries AS (
          SELECT w.project_id, w.thread_id, w.task_id, MIN(a.sequence) AS first_publication,
                 MAX(a.created_at) AS last_publication
          FROM project_agent_activity a
          JOIN project_agent_managed_workers w
            ON w.project_id = a.project_id AND w.thread_id = a.actor_thread_id
          JOIN projection_threads th ON th.thread_id = w.thread_id
          JOIN projection_turns t ON t.thread_id = th.thread_id AND t.turn_id = th.latest_turn_id
          JOIN projection_thread_sessions s ON s.thread_id = w.thread_id
          WHERE a.project_id = ${projectId} AND a.actor_kind = 'worker' AND a.kind = 'document-written'
            AND (json_extract(a.source_json, '$.path') GLOB 'library/*'
              OR (json_extract(a.source_json, '$') IS NULL AND a.summary GLOB 'Added * to the library from *'))
            AND th.deleted_at IS NULL AND th.archived_at IS NULL
            AND t.state = 'completed' AND t.started_without_git_workspace = 0
            AND (t.checkpoint_status IS NULL OR t.checkpoint_status IN ('missing', 'error'))
            AND a.created_at BETWEEN t.started_at AND t.completed_at
            AND s.active_turn_id IS NULL AND s.status IN ('ready','stopped')
            AND NOT EXISTS (
              SELECT 1 FROM projection_turns pending WHERE pending.thread_id = w.thread_id
                AND pending.turn_id IS NULL AND pending.state = 'pending' AND pending.pending_message_id IS NOT NULL
            )
            AND EXISTS (
              SELECT 1 FROM projection_thread_activities terminal WHERE terminal.thread_id = w.thread_id
                AND terminal.turn_id = t.turn_id AND terminal.kind = 'turn.completed'
                AND json_extract(terminal.payload_json, '$.state') = 'completed'
            )
          GROUP BY w.project_id, w.thread_id, t.turn_id
          HAVING w.settled_at IS NULL OR w.settled_at < MAX(a.created_at)
        )
        INSERT INTO project_agent_event_inbox
          (inbox_id, project_id, source_thread_id, source_event_id, event_type, task_id, eligible_wake, created_at)
        SELECT lower(hex(randomblob(16))), d.project_id, d.thread_id, 'worker-library-handback:' || first.activity_id,
               'worker.library-handback', d.task_id, 1,
               CASE WHEN cursor.processed_through_created_at >= ${now}
                    THEN strftime('%Y-%m-%dT%H:%M:%fZ', cursor.processed_through_created_at, '+0.001 seconds')
                    ELSE ${now} END
        FROM deliveries d
        LEFT JOIN project_agent_cursors cursor ON cursor.project_id = d.project_id
        JOIN project_agent_activity first ON first.project_id = d.project_id AND first.sequence = d.first_publication
        WHERE NOT EXISTS (
          SELECT 1 FROM project_agent_event_inbox notified WHERE notified.project_id = d.project_id
            AND notified.source_thread_id = d.thread_id AND notified.eligible_wake = 1
            AND notified.event_type IN ('thread.turn-diff-completed', 'worker.completed', 'worker.library-handback')
            AND notified.created_at >= d.last_publication
        )
        ON CONFLICT (source_event_id) DO NOTHING
      `.pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectAgentRepository.enqueueLateLibraryHandbacks"),
        ),
        Effect.asVoid,
      ),
    insertInboxEvent: (event, checkpointTurnId) =>
      sql<{ readonly inbox_id: string; readonly eligible_wake: number }>`
        INSERT INTO project_agent_event_inbox (
          inbox_id, project_id, source_thread_id, source_event_id, event_type, task_id, eligible_wake, created_at
        ) VALUES (
          ${event.id}, ${event.projectId}, ${event.sourceThreadId}, ${event.sourceEventId},
          ${event.eventType}, ${event.taskId},
          CASE WHEN ${event.eligibleWake ? 1 : 0} = 0 THEN 0
               WHEN ${checkpointTurnId ?? null} IS NOT NULL AND EXISTS (
                 SELECT 1 FROM projection_turns t
                 JOIN project_agent_activity a ON a.project_id = ${event.projectId} AND a.actor_thread_id = t.thread_id
                   AND a.created_at BETWEEN t.started_at AND t.completed_at
                 JOIN project_agent_event_inbox e ON e.source_event_id = 'worker-library-handback:' || a.activity_id
                 WHERE t.thread_id = ${event.sourceThreadId} AND t.turn_id = ${checkpointTurnId ?? null}
               ) THEN 0 ELSE 1 END, ${event.createdAt}
        )
        ON CONFLICT (source_event_id) DO NOTHING
        RETURNING inbox_id, eligible_wake
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.insertInboxEvent")),
        Effect.map((rows) => ({
          inserted: rows.length > 0,
          event: rows[0] ? { ...event, eligibleWake: rows[0].eligible_wake === 1 } : event,
        })),
      ),
    listInboxAfter: (input) =>
      sql<Record<string, unknown>>`
        SELECT
          inbox_id AS "id", project_id AS "projectId", source_thread_id AS "sourceThreadId",
          source_event_id AS "sourceEventId", event_type AS "eventType", task_id AS "taskId",
          eligible_wake AS "eligibleWake", created_at AS "createdAt"
        FROM project_agent_event_inbox
        WHERE project_id = ${input.projectId}
          AND (
            ${input.afterCreatedAt ?? null} IS NULL
            OR created_at > ${input.afterCreatedAt ?? ""}
            OR (
              created_at = ${input.afterCreatedAt ?? ""}
              AND inbox_id > ${input.afterId ?? ""}
            )
          )
        ORDER BY created_at ASC, inbox_id ASC
        LIMIT ${input.limit}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.listInboxAfter")),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            decodeInboxRow(row).pipe(
              Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.listInboxAfter")),
            ),
          ),
        ),
      ),
    getInboxEvent: (input) =>
      sql<Record<string, unknown>>`
        SELECT
          inbox_id AS "id", project_id AS "projectId", source_thread_id AS "sourceThreadId",
          source_event_id AS "sourceEventId", event_type AS "eventType", task_id AS "taskId",
          eligible_wake AS "eligibleWake", created_at AS "createdAt"
        FROM project_agent_event_inbox
        WHERE project_id = ${input.projectId} AND inbox_id = ${input.inboxId}
        LIMIT 1
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getInboxEvent")),
        Effect.flatMap((rows) =>
          rows[0]
            ? decodeInboxRow(rows[0]).pipe(
                Effect.map(Option.some),
                Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.getInboxEvent")),
              )
            : Effect.succeed(Option.none()),
        ),
      ),
    hasInboxEventAt: (input) =>
      sql<{ readonly present: number }>`
        SELECT 1 AS present FROM project_agent_event_inbox
        WHERE source_event_id = ${input.sourceEventId}
          AND project_id = ${input.projectId}
          AND source_thread_id = ${input.sourceThreadId}
          AND created_at = ${input.createdAt}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.hasInboxEventAt")),
        Effect.map((rows) => rows.length > 0),
      ),
    getCursor: (projectId) =>
      sql<{
        readonly processedThroughInboxId: string | null;
        readonly processedThroughCreatedAt: string | null;
        readonly frozenFromInboxId: string | null;
        readonly frozenToInboxId: string | null;
        readonly coordinatorBusy: number;
        readonly coordinatorBusySince: string | null;
      }>`
        SELECT
          processed_through_inbox_id AS "processedThroughInboxId",
          processed_through_created_at AS "processedThroughCreatedAt",
          frozen_from_inbox_id AS "frozenFromInboxId",
          frozen_to_inbox_id AS "frozenToInboxId",
          coordinator_busy AS "coordinatorBusy",
          coordinator_busy_since AS "coordinatorBusySince"
        FROM project_agent_cursors
        WHERE project_id = ${projectId}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getCursor")),
        Effect.map((rows) => {
          const row = rows[0];
          return {
            processedThroughInboxId: row?.processedThroughInboxId ?? null,
            processedThroughCreatedAt: row?.processedThroughCreatedAt ?? null,
            frozenFromInboxId: row?.frozenFromInboxId ?? null,
            frozenToInboxId: row?.frozenToInboxId ?? null,
            coordinatorBusy: row?.coordinatorBusy === 1,
            coordinatorBusySince: row?.coordinatorBusySince ?? null,
          };
        }),
      ),
    saveCursor: (input) =>
      sql`
        INSERT INTO project_agent_cursors (
          project_id, processed_through_inbox_id, processed_through_created_at,
          frozen_from_inbox_id, frozen_to_inbox_id,
          coordinator_busy, coordinator_busy_since, updated_at
        ) VALUES (
          ${input.projectId}, ${input.processedThroughInboxId}, ${input.processedThroughCreatedAt},
          ${input.frozenFromInboxId}, ${input.frozenToInboxId},
          ${input.coordinatorBusy ? 1 : 0}, ${input.coordinatorBusySince}, ${input.updatedAt}
        )
        ON CONFLICT (project_id) DO UPDATE SET
          processed_through_inbox_id = excluded.processed_through_inbox_id,
          processed_through_created_at = excluded.processed_through_created_at,
          frozen_from_inbox_id = excluded.frozen_from_inbox_id,
          frozen_to_inbox_id = excluded.frozen_to_inbox_id,
          coordinator_busy = excluded.coordinator_busy,
          coordinator_busy_since = excluded.coordinator_busy_since,
          updated_at = excluded.updated_at
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveCursor")),
        Effect.asVoid,
      ),
    getReceipt: (input) =>
      sql<ProjectAgentReceipt>`
        SELECT request_id AS "requestId", project_id AS "projectId", operation,
          result_json AS "resultJson", created_at AS "createdAt"
        FROM project_agent_receipts
        WHERE request_id = ${input.requestId} AND project_id = ${input.projectId}
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.getReceipt")),
        Effect.flatMap((rows) =>
          rows[0]
            ? Schema.decodeUnknownEffect(ProjectAgentReceipt)(rows[0]).pipe(
                Effect.map(Option.some),
                Effect.mapError(toPersistenceDecodeError("ProjectAgentRepository.getReceipt")),
              )
            : Effect.succeed(Option.none()),
        ),
      ),
    saveReceipt: (receipt) =>
      sql`
        INSERT INTO project_agent_receipts (request_id, project_id, operation, result_json, created_at)
        VALUES (${receipt.requestId}, ${receipt.projectId}, ${receipt.operation}, ${receipt.resultJson}, ${receipt.createdAt})
        ON CONFLICT (request_id) DO NOTHING
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveReceipt")),
        Effect.asVoid,
      ),
    listWorkerBatchRollupRetries: (projectId) =>
      SqlSchema.findAll({
        Request: ProjectId,
        Result: Schema.Struct({
          requestId: Schema.String,
          threadId: ThreadId,
          batchId: Schema.String,
        }),
        // Use the request ID prefix index. The project index would visit every
        // past operation for the project on each health tick.
        execute: (id) => sql`
          SELECT request_id AS "requestId",
            json_extract(result_json, '$.threadId') AS "threadId",
            json_extract(result_json, '$.batchId') AS "batchId"
          FROM project_agent_receipts
          WHERE request_id GLOB ${`${workerBatchRollupRetryPrefix(id)}*`}
            AND operation = ${WORKER_BATCH_ROLLUP_RETRY_OPERATION}
            AND +project_id = ${id}
        `,
      })(projectId).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectAgentRepository.listWorkerBatchRollupRetries",
            "receipt",
          ),
        ),
      ),
    deleteWorkerBatchRollupRetry: ({ projectId, requestId }) =>
      sql`
        DELETE FROM project_agent_receipts
        WHERE project_id = ${projectId}
          AND request_id = ${requestId}
          AND operation = ${WORKER_BATCH_ROLLUP_RETRY_OPERATION}
      `.pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectAgentRepository.deleteWorkerBatchRollupRetry"),
        ),
        Effect.asVoid,
      ),
    countRunningWorkers: (projectId) =>
      // Running capacity covers task-assigned threads plus managed workers
      // that have not settled yet (coordinator-created threads tracked
      // without a task); a thread appearing in both counts once.
      sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count
        FROM (
          SELECT assigned_thread_id AS thread_id
          FROM project_agent_tasks
          WHERE project_id = ${projectId} AND status = 'running' AND archived_at IS NULL
            AND assigned_thread_id IS NOT NULL
          UNION
          SELECT thread_id
          FROM project_agent_managed_workers
          WHERE project_id = ${projectId} AND settled_at IS NULL
        )
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.countRunningWorkers")),
        Effect.map((rows) => rows[0]?.count ?? 0),
      ),
    findTaskByAssignedThread: (threadId) =>
      getTaskByThreadRow({ threadId }).pipe(
        Effect.flatMap((option) =>
          Option.match(option, {
            onNone: () => Effect.succeed(Option.none<ProjectTask>()),
            onSome: (row) => withTaskDeps(row).pipe(Effect.map(Option.some)),
          }),
        ),
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.findTaskByAssignedThread", "task"),
        ),
      ),
    upsertManagedWorker: (worker) =>
      sql`
        INSERT INTO project_agent_managed_workers (
          project_id, thread_id, batch_id, request_id, title, task_id,
          settled_at, settle_outcome, waiting_since, stuck_kind, stuck_since,
          task_prompt, recovery_episode, recovery_step, nudge_at, recoveries_used,
          needs_you, needs_you_at,
          active_turn_origin, active_turn_command_id, result_summary, result_at,
          created_at, updated_at
        ) VALUES (
          ${worker.projectId}, ${worker.threadId}, ${worker.batchId}, ${worker.requestId},
          ${worker.title}, ${worker.taskId}, ${worker.settledAt}, ${worker.settleOutcome},
          ${worker.waitingSince}, ${worker.stuckKind}, ${worker.stuckSince},
          ${worker.taskPrompt}, ${worker.recoveryEpisode}, ${worker.recoveryStep},
          ${worker.nudgeAt}, ${worker.recoveriesUsed},
          ${worker.needsYou ? 1 : 0}, ${worker.needsYouAt},
          ${worker.activeTurnOrigin}, ${worker.activeTurnCommandId},
          ${worker.resultSummary}, ${worker.resultAt},
          ${worker.createdAt}, ${worker.updatedAt}
        )
        ON CONFLICT (project_id, thread_id) DO UPDATE SET
          batch_id = excluded.batch_id,
          request_id = excluded.request_id,
          title = excluded.title,
          task_id = COALESCE(excluded.task_id, project_agent_managed_workers.task_id),
          settled_at = excluded.settled_at,
          settle_outcome = excluded.settle_outcome,
          waiting_since = excluded.waiting_since,
          stuck_kind = excluded.stuck_kind,
          stuck_since = excluded.stuck_since,
          task_prompt = COALESCE(excluded.task_prompt, project_agent_managed_workers.task_prompt),
          recovery_episode = excluded.recovery_episode,
          recovery_step = excluded.recovery_step,
          nudge_at = excluded.nudge_at,
          recoveries_used = excluded.recoveries_used,
          needs_you = excluded.needs_you,
          needs_you_at = excluded.needs_you_at,
          active_turn_origin = excluded.active_turn_origin,
          active_turn_command_id = excluded.active_turn_command_id,
          result_summary = excluded.result_summary,
          result_at = excluded.result_at,
          updated_at = excluded.updated_at
      `.pipe(
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.upsertManagedWorker")),
        Effect.as(worker),
      ),
    saveManagedWorkerMonitor: (input) =>
      // Monitor-owned columns only, compare-and-set on the row's own
      // `updated_at` so a stale health-loop read cannot revert a concurrent
      // settle (a miss reports `applied: false`; the caller re-reads or
      // drops the write rather than clobbering fresher state).
      SqlSchema.findOneOption({
        Request: Schema.Struct({
          worker: WorkerRow,
          expectedUpdatedAt: IsoDateTime,
        }),
        Result: ChangedRow,
        execute: ({ worker, expectedUpdatedAt }) => sql`
          UPDATE project_agent_managed_workers SET
            settled_at = ${worker.settledAt},
            settle_outcome = ${worker.settleOutcome},
            waiting_since = ${worker.waitingSince},
            stuck_kind = ${worker.stuckKind},
            stuck_since = ${worker.stuckSince},
            task_prompt = COALESCE(${worker.taskPrompt}, project_agent_managed_workers.task_prompt),
            recovery_episode = ${worker.recoveryEpisode},
            recovery_step = ${worker.recoveryStep},
            nudge_at = ${worker.nudgeAt},
            recoveries_used = ${worker.recoveriesUsed},
            needs_you = ${worker.needsYou ? 1 : 0},
            needs_you_at = ${worker.needsYouAt},
            active_turn_origin = ${worker.activeTurnOrigin},
            active_turn_command_id = ${worker.activeTurnCommandId},
            result_summary = ${worker.resultSummary},
            result_at = ${worker.resultAt},
            updated_at = ${worker.updatedAt}
          WHERE thread_id = ${worker.threadId} AND updated_at = ${expectedUpdatedAt}
          RETURNING 1 AS changed
        `,
      })({ worker: toWorkerRow(input.worker), expectedUpdatedAt: input.expectedUpdatedAt }).pipe(
        Effect.map((option) => ({ applied: Option.isSome(option) })),
        Effect.mapError(toPersistenceSqlError("ProjectAgentRepository.saveManagedWorkerMonitor")),
      ),
    findManagedWorkerByThread: (threadId) =>
      SqlSchema.findOneOption({
        Request: Schema.Struct({ threadId: ThreadId }),
        Result: WorkerRow,
        execute: ({ threadId }) => sql`
          SELECT
            project_id AS "projectId", thread_id AS "threadId", batch_id AS "batchId",
            request_id AS "requestId", title, task_id AS "taskId",
            settled_at AS "settledAt", settle_outcome AS "settleOutcome",
            waiting_since AS "waitingSince", stuck_kind AS "stuckKind",
            stuck_since AS "stuckSince", task_prompt AS "taskPrompt",
            recovery_episode AS "recoveryEpisode", recovery_step AS "recoveryStep",
            nudge_at AS "nudgeAt", recoveries_used AS "recoveriesUsed",
            needs_you AS "needsYou", needs_you_at AS "needsYouAt",
            active_turn_origin AS "activeTurnOrigin",
            active_turn_command_id AS "activeTurnCommandId",
            result_summary AS "resultSummary", result_at AS "resultAt",
            created_at AS "createdAt", updated_at AS "updatedAt"
          FROM project_agent_managed_workers
          WHERE thread_id = ${threadId}
        `,
      })({ threadId }).pipe(
        Effect.map(Option.map(toWorker)),
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectAgentRepository.findManagedWorkerByThread",
            "worker",
          ),
        ),
      ),
    listManagedWorkers: (projectId) =>
      SqlSchema.findAll({
        Request: Schema.Struct({ projectId: ProjectId }),
        Result: WorkerRow,
        execute: ({ projectId }) => sql`
          SELECT
            project_id AS "projectId", thread_id AS "threadId", batch_id AS "batchId",
            request_id AS "requestId", title, task_id AS "taskId",
            settled_at AS "settledAt", settle_outcome AS "settleOutcome",
            waiting_since AS "waitingSince", stuck_kind AS "stuckKind",
            stuck_since AS "stuckSince", task_prompt AS "taskPrompt",
            recovery_episode AS "recoveryEpisode", recovery_step AS "recoveryStep",
            nudge_at AS "nudgeAt", recoveries_used AS "recoveriesUsed",
            needs_you AS "needsYou", needs_you_at AS "needsYouAt",
            active_turn_origin AS "activeTurnOrigin",
            active_turn_command_id AS "activeTurnCommandId",
            result_summary AS "resultSummary", result_at AS "resultAt",
            created_at AS "createdAt", updated_at AS "updatedAt"
          FROM project_agent_managed_workers
          WHERE project_id = ${projectId}
          ORDER BY created_at ASC, thread_id ASC
        `,
      })({ projectId }).pipe(
        Effect.map((rows) => rows.map(toWorker)),
        Effect.mapError(
          toPersistenceSqlOrDecodeError("ProjectAgentRepository.listManagedWorkers", "worker"),
        ),
      ),
    hasPublishedWorkerBatchRollup: ({ coordinatorThreadId, batchId }) =>
      sql<{ found: number }>`
        SELECT 1 AS found FROM projection_thread_activities
        WHERE activity_id GLOB 'agent-monitor:rollup:*'
          AND thread_id = ${coordinatorThreadId} AND kind = 'synara.workers.settled'
          AND json_extract(payload_json, '$.batchId') = ${batchId}
        LIMIT 1
      `.pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectAgentRepository.hasPublishedWorkerBatchRollup"),
        ),
        Effect.map((rows) => rows.length > 0),
      ),
    listManagedWorkersByBatch: (input) =>
      SqlSchema.findAll({
        Request: Schema.Struct({ projectId: ProjectId, batchId: Schema.String }),
        Result: WorkerRow,
        execute: ({ projectId, batchId }) => sql`
          SELECT
            project_id AS "projectId", thread_id AS "threadId", batch_id AS "batchId",
            request_id AS "requestId", title, task_id AS "taskId",
            settled_at AS "settledAt", settle_outcome AS "settleOutcome",
            waiting_since AS "waitingSince", stuck_kind AS "stuckKind",
            stuck_since AS "stuckSince", task_prompt AS "taskPrompt",
            recovery_episode AS "recoveryEpisode", recovery_step AS "recoveryStep",
            nudge_at AS "nudgeAt", recoveries_used AS "recoveriesUsed",
            needs_you AS "needsYou", needs_you_at AS "needsYouAt",
            active_turn_origin AS "activeTurnOrigin",
            active_turn_command_id AS "activeTurnCommandId",
            result_summary AS "resultSummary", result_at AS "resultAt",
            created_at AS "createdAt", updated_at AS "updatedAt"
          FROM project_agent_managed_workers
          WHERE project_id = ${projectId} AND batch_id = ${batchId}
          ORDER BY created_at ASC, thread_id ASC
        `,
      })(input).pipe(
        Effect.map((rows) => rows.map(toWorker)),
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectAgentRepository.listManagedWorkersByBatch",
            "worker",
          ),
        ),
      ),
  };

  return impl;
});

export const ProjectAgentRepositoryLive = Layer.effect(
  ProjectAgentRepository,
  makeProjectAgentRepository,
);
