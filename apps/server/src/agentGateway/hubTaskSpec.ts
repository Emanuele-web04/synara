// FILE: hubTaskSpec.ts
// Purpose: The creation spec a Hub task is frozen with: its environment (a repository task runs
//          in its own worktree, a Hub's general workspace stays local) and runtime mode (a mate's
//          worktree tasks edit with full access; others inherit the coordinator's mode). Shared by
//          the Hub work gateway and SynMate's direct hand-offs, so both start the same task.
// Layer: Agent gateway helpers

import type {
  HubWorkRecord,
  ProjectId,
  RuntimeMode,
  SynaraCreateThreadSpec,
} from "@synara/contracts";
import { Effect, Option } from "effect";

import type { GitCoreShape } from "../git/Services/GitCore";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery";
import { ToolInputError } from "./toolInput";

export function resolveHubTaskSpec(input: {
  readonly snapshotQuery: Pick<ProjectionSnapshotQueryShape, "getProjectShellById">;
  readonly git: Pick<GitCoreShape, "readBranchContext">;
  readonly spec: SynaraCreateThreadSpec;
  /** The Hub's own project, where a task without `projectId` runs. */
  readonly hubProjectId: ProjectId;
  readonly mateHub: boolean;
  /** The coordinator's runtime mode, inherited when the task sets none. */
  readonly inheritedRuntimeMode: RuntimeMode;
}) {
  return Effect.gen(function* () {
    const { spec } = input;
    const project = yield* input.snapshotQuery.getProjectShellById(
      spec.projectId ?? input.hubProjectId,
    );
    if (Option.isNone(project))
      return yield* Effect.fail(new ToolInputError("Target project was not found."));
    // Repository workers default to isolated worktrees; a Hub's general workspace stays local.
    const repositoryContext =
      spec.environment === "worktree" ||
      (spec.environment === undefined && project.value.kind === "project")
        ? yield* input.git.readBranchContext(project.value.workspaceRoot)
        : null;
    if (spec.environment === "worktree" && !repositoryContext?.isRepo)
      return yield* Effect.fail(
        new ToolInputError(
          "Worktree workers require a Git repository. Pass its projectId or use environment: local.",
        ),
      );
    const environment = spec.environment ?? (repositoryContext?.isRepo ? "worktree" : "local");
    // A mate's worktree tasks edit with full access; its chat stays approval-required.
    const mateTaskRuntimeMode =
      input.mateHub && environment === "worktree" && spec.runtimeMode === undefined
        ? ("full-access" as const)
        : undefined;
    const resolved: HubWorkRecord["creationSpec"] = {
      ...spec,
      environment,
      ...(mateTaskRuntimeMode ? { runtimeMode: mateTaskRuntimeMode } : {}),
      ...(spec.runtimeMode === undefined && !mateTaskRuntimeMode
        ? { inheritedRuntimeMode: input.inheritedRuntimeMode }
        : {}),
    };
    return resolved;
  });
}
