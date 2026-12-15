import type { OrchestrationProject, OrchestrationProjectShell, ProjectId } from "@synara/contracts";
import { Effect } from "effect";

import { GitHubCliError } from "../git/Errors";
import { isValidGitHubRepositoryNameWithOwner } from "../pullRequests.logic";
import type { GitHubRepositoryInventory } from "./repositoryResolution";

export function liveProjectFromShell(shell: OrchestrationProjectShell): OrchestrationProject {
  return { ...shell, deletedAt: null };
}

// Boolean, not a type predicate: callers pass values typed GitHubCliError, so a predicate would narrow the false branch to never.
export function isGlobalGitHubCliError(error: unknown): boolean {
  return (
    error instanceof GitHubCliError &&
    (error.reason === "not-installed" || error.reason === "not-authenticated")
  );
}

export function isLiveRepositoryProject(project: OrchestrationProject): boolean {
  return project.kind === "project" && project.deletedAt === null;
}

export function makeProjectRepositoryAccess(dependencies: {
  readonly listProjects: () => Effect.Effect<ReadonlyArray<OrchestrationProject>, unknown>;
  readonly resolveProjectRepositories: (
    project: OrchestrationProject,
  ) => Effect.Effect<GitHubRepositoryInventory, unknown>;
}) {
  const findProject = (projectId: ProjectId) =>
    dependencies.listProjects().pipe(
      Effect.flatMap((allProjects) => {
        const project = allProjects.find(
          (candidate) => candidate.id === projectId && isLiveRepositoryProject(candidate),
        );
        return project ? Effect.succeed(project) : Effect.fail(new Error("Project not found."));
      }),
    );

  const validateRepository = (repository: string) => {
    const normalized = repository.trim();
    return isValidGitHubRepositoryNameWithOwner(normalized)
      ? Effect.succeed(normalized)
      : Effect.fail(new Error("Invalid GitHub repository identity."));
  };

  const validateProjectRepository = (project: OrchestrationProject, repositoryInput: string) =>
    Effect.gen(function* () {
      const repository = yield* validateRepository(repositoryInput);
      const inventory = yield* dependencies.resolveProjectRepositories(project);
      if (!inventory.authoritative) {
        return yield* Effect.fail(new Error("GitHub repository inventory is unavailable."));
      }
      const matched = inventory.repositories.find(
        (candidate) => candidate.nameWithOwner.toLowerCase() === repository.toLowerCase(),
      );
      if (!matched) {
        return yield* Effect.fail(
          new Error("GitHub repository does not belong to the selected project."),
        );
      }
      return matched.nameWithOwner;
    });

  return { findProject, validateRepository, validateProjectRepository };
}
