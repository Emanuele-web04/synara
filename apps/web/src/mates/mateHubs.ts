// FILE: mateHubs.ts
// Purpose: Which Hubs are SynMate mates. Every mate is built on a Hub, but mates are listed and
//          opened only on the Mates page, so the Hubs UI (its sidebar section, the /hubs
//          landing, the Hubs a thread can move to) skips them. Without SynMate (Stable) no Hub is
//          a mate.
// Layer: SynMate state
// Exports: MateProjectIds, mateProjectIdsOf, withoutMateHubs, useMateProjectIds, useIsMateProject

import type { Mate, ProjectId } from "@synara/contracts";
import { MATES_ON } from "../betaFeatures";
import { type MatesStatus, useMatesLiveSync, useMatesStore } from "./matesStore";

/** The mates' Hub project ids; null until SynMate's first snapshot says which Hubs are mates. */
export type MateProjectIds = ReadonlySet<ProjectId> | null;

const NO_MATES: ReadonlySet<ProjectId> = new Set();

export function mateProjectIdsOf(
  status: MatesStatus,
  mates: readonly Pick<Mate, "id">[],
): MateProjectIds {
  if (status === "idle" || status === "loading") return null;
  return mates.length === 0 ? NO_MATES : new Set(mates.map((mate) => mate.id));
}

/** The Hubs the Hubs UI lists: none until the mates are known, so a mate never flashes in. */
export function withoutMateHubs<T extends { readonly id: ProjectId }>(
  projects: readonly T[],
  mateIds: MateProjectIds,
): T[] {
  if (mateIds === null) return [];
  return projects.filter((project) => !mateIds.has(project.id));
}

// One set per snapshot for every caller, so lists derived from it (shared across the sidebar
// and the Inbox) see the same reference.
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

/** Whether `projectId` is a mate's Hub (false while unknown). */
export function useIsMateProject(projectId: ProjectId | null | undefined): boolean {
  return useMatesStore(
    (store) =>
      MATES_ON && projectId != null && store.data.mates.some((mate) => mate.id === projectId),
  );
}
