// FILE: AutomationWatchGates.ts
// Purpose: Builds the watch gate checker from the pull request service, the git layer and the
//          project read model. A gate reads the automation's project and the projects linked to
//          it (a Hub's repositories), in that order, and nothing else.
// Layer: Automation service layer

import type { ProjectId } from "@synara/contracts";
import { Effect, Layer } from "effect";

import { GitCore } from "../../git/Services/GitCore.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectAgentRepository } from "../../persistence/Services/ProjectAgentRepository.ts";
import { PullRequestService } from "../../pullRequests/Services/PullRequestService.ts";
import { AutomationWatchGates } from "../Services/AutomationWatchGates.ts";
import { makeWatchGateEvaluator } from "../watchGateProbes.ts";

export const AutomationWatchGatesLive = Layer.effect(
  AutomationWatchGates,
  Effect.gen(function* () {
    const pullRequests = yield* PullRequestService;
    const git = yield* GitCore;
    const projections = yield* ProjectionSnapshotQuery;
    const projectAgents = yield* ProjectAgentRepository;

    const projectsFor = (projectId: ProjectId) =>
      Effect.gen(function* () {
        const linked = yield* projectAgents
          .listLinkedProjectIds(projectId)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<ProjectId> => []));
        const ids = [projectId, ...linked.filter((id) => id !== projectId)];
        const shells = yield* projections.getProjectShellsByIds(ids);
        return ids.flatMap((id) => {
          const shell = shells.find((entry) => entry.id === id);
          return shell ? [{ id: shell.id, workspaceRoot: shell.workspaceRoot }] : [];
        });
      });

    return {
      evaluate: makeWatchGateEvaluator({
        projectsFor,
        readPullRequest: (input) => pullRequests.detail(input),
        execGit: (input) => git.execute(input),
      }),
    };
  }),
);
