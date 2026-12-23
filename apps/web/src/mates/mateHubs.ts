import type { Mate, ProjectId } from "@synara/contracts";
import { MATES_ON } from "../betaFeatures";
import { type MatesStatus, useMatesLiveSync, useMatesStore } from "./matesStore";

export type MateProjectIds = ReadonlySet<ProjectId> | null;

const NO_MATES: ReadonlySet<ProjectId> = new Set();

export function mateProjectIdsOf(
  status: MatesStatus,
  mates: readonly Pick<Mate, "id">[],
): MateProjectIds {
  if (status === "idle" || status === "loading") return null;
  return mates.length === 0 ? NO_MATES : new Set(mates.map((mate) => mate.id));
}

export function withoutMateHubs<T extends { readonly id: ProjectId }>(
  projects: readonly T[],
  mateIds: MateProjectIds,
): T[] {
  if (mateIds === null) return [];
  return projects.filter((project) => !mateIds.has(project.id));
}

let lastMateProjectIds: {
  readonly status: MatesStatus;
  readonly mates: readonly Pick<Mate, "id">[];
  readonly ids: MateProjectIds;
} | null = null;

function sharedMateProjectIdsOf(
  status: MatesStatus,
  mates: readonly Pick<Mate, "id">[],
): MateProjectIds {
  if (lastMateProjectIds?.status !== status || lastMateProjectIds.mates !== mates) {
    lastMateProjectIds = { status, mates, ids: mateProjectIdsOf(status, mates) };
  }
  return lastMateProjectIds.ids;
}

export function useMateProjectIds(): MateProjectIds {
  const status = useMatesStore((store) => store.status);
  const mates = useMatesStore((store) => store.data.mates);
  useMatesLiveSync();
  return MATES_ON ? sharedMateProjectIdsOf(status, mates) : NO_MATES;
}

const hasMate = (mates: readonly Pick<Mate, "id">[], projectId: ProjectId | null | undefined) =>
  MATES_ON && projectId != null && mates.some((mate) => mate.id === projectId);

export function useIsMateProject(projectId: ProjectId | null | undefined): boolean {
  return useMatesStore((store) => hasMate(store.data.mates, projectId));
}

export function isMateProject(projectId: ProjectId | null | undefined): boolean {
  return hasMate(useMatesStore.getState().data.mates, projectId);
}
