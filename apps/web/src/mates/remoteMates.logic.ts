// FILE: remoteMates.logic.ts
// Purpose: Where another computer's mate opens and which one its page shows: the controlling
//          window shows a connected computer's Mates page at
//          `/remote?environment=<id>&path=/mates?mate=<id>` (SynMate itself without `mate`).
//          And how the Mates sidebar lists mates across computers: one computer at a time (this
//          one, or a connected one picked in its filter), so a mate never lists twice.
// Layer: SynMate logic
// Exports: remoteSelection, remoteMatePath, sidebarMateLayout, everySidebarMate, computerScope,
//          openRemoteMate, openSidebarMate, SidebarMateEntry, SidebarMateLayout,
//          SidebarMateComputer, MatesComputerScope

import type { Mate } from "@synara/contracts";

import type { WorkspaceMateSummary } from "~/lib/hosts/workspaceFrame";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { matesPageSearch } from "./matesNotifications.logic";
import { mateNeedsYou, orderedMates } from "./matesState.logic";

/** Which remote mate the page shows: `/remote?environment=…&path=/mates?mate=…`. */
export function remoteSelection(
  pathname: string,
  searchStr: string,
): { readonly environmentId: string; readonly mateId: string | null } | null {
  if (pathname !== "/remote") return null;
  const params = new URLSearchParams(searchStr);
  const environmentId = params.get("environment");
  const path = params.get("path") ?? "";
  if (!environmentId || !path.startsWith("/mates")) return null;
  const query = path.split("?")[1] ?? "";
  return { environmentId, mateId: new URLSearchParams(query).get("mate") };
}

export function remoteMatePath(mate: Pick<Mate, "id" | "kind">): string {
  const search = matesPageSearch(mate);
  return search.mate ? `/mates?mate=${encodeURIComponent(search.mate)}` : "/mates";
}

/** A mate as the Mates sidebar lists it: on this computer, or on a connected one. */
export type SidebarMateEntry =
  | { readonly where: "here"; readonly mate: Mate }
  | {
      readonly where: "remote";
      readonly mate: WorkspaceMateSummary;
      readonly session: WorkspaceSession;
      readonly host: string;
    };

type RemoteMateEntry = Extract<SidebarMateEntry, { readonly where: "remote" }>;

/** Which computer's mates the sidebar lists: this one, or one connected computer. */
export type MatesComputerScope = "here" | `computer:${string}`;

export const computerScope = (hostId: string): `computer:${string}` => `computer:${hostId}`;

/** A connected computer that publishes mates: one option of the sidebar's computer filter. */
export interface SidebarMateComputer {
  readonly scope: `computer:${string}`;
  readonly hostId: string;
  readonly host: string;
  /** One of its mates waits on the user. */
  readonly needsYou: boolean;
}

export interface SidebarMateLayout {
  /** Empty with no other computer's mates to list: the sidebar then shows no filter. */
  readonly computers: readonly SidebarMateComputer[];
  /** The scope in force: the asked one, or this computer once its computer is gone. */
  readonly scope: MatesComputerScope;
  /** One of this computer's mates waits on the user. */
  readonly hereNeedsYou: boolean;
  /** The listed computer's SynMate and pinned mates. */
  readonly tiles: readonly SidebarMateEntry[];
  readonly needsYou: readonly SidebarMateEntry[];
  readonly rest: readonly SidebarMateEntry[];
  /** The listed computer has no mate besides its SynMate; false where it lists none at all. */
  readonly alone: boolean;
  /** The entries on screen, top to bottom: Cmd-1..9 follow it. */
  readonly order: readonly SidebarMateEntry[];
}

/** A connected computer's mates, in the sidebar's order: its SynMate, pinned, the rest. */
function remoteEntries(session: WorkspaceSession): RemoteMateEntry[] {
  const { main, pinned, others } = orderedMates(session.summary?.mates ?? []);
  return [...(main ? [main] : []), ...pinned, ...others].map((mate) => ({
    where: "remote",
    mate,
    session,
    host: session.host.hostName,
  }));
}

const isRow = (entry: SidebarMateEntry) => entry.mate.kind !== "main" && !entry.mate.pinned;

/** A computer whose only mate is its SynMate. */
const isAlone = (entries: readonly SidebarMateEntry[]) =>
  entries.length > 0 && entries.every((entry) => entry.mate.kind === "main");

/**
 * The Mates sidebar for `view`: one computer at a time (this one, or the filter on a connected
 * one), so the same mate never lists twice. It lists as tiles (its SynMate and pinned mates,
 * always on top), then its rows: those waiting on the user ("Needs you": an approval, a
 * question, a proposal) first, then the rest. The group is derived: a row returns to its place
 * when the wait ends; a tile keeps its place and its amber dot.
 */
export function sidebarMateLayout(
  mates: readonly Mate[],
  sessions: readonly WorkspaceSession[],
  view: { readonly scope: MatesComputerScope } = { scope: "here" },
): SidebarMateLayout {
  const remotes = sessions
    .map((session) => ({ session, entries: remoteEntries(session) }))
    .filter((remote) => remote.entries.length > 0);
  const computers = remotes.map(
    ({ session, entries }): SidebarMateComputer => ({
      scope: computerScope(session.host.hostId),
      hostId: session.host.hostId,
      host: session.host.hostName,
      needsYou: entries.some((entry) => mateNeedsYou(entry.mate)),
    }),
  );
  const listed = remotes.find(({ session }) => computerScope(session.host.hostId) === view.scope);
  const here = orderedMates(mates);
  const entries: readonly SidebarMateEntry[] =
    listed?.entries ??
    [...(here.main ? [here.main] : []), ...here.pinned, ...here.others].map(
      (mate): SidebarMateEntry => ({ where: "here", mate }),
    );
  const tiles = entries.filter((entry) => !isRow(entry));
  const rows = entries.filter(isRow);
  const needsYou = rows.filter((entry) => mateNeedsYou(entry.mate));
  const rest = rows.filter((entry) => !mateNeedsYou(entry.mate));
  return {
    computers,
    scope: listed ? view.scope : "here",
    hereNeedsYou: mates.some(mateNeedsYou),
    tiles,
    needsYou,
    rest,
    alone: isAlone(entries),
    order: [...tiles, ...needsYou, ...rest],
  };
}

/** Every computer's mates, this computer's first: what Cmd-K searches. */
export function everySidebarMate(
  mates: readonly Mate[],
  sessions: readonly WorkspaceSession[],
): SidebarMateEntry[] {
  const { main, pinned, others } = orderedMates(mates);
  return [
    ...[...(main ? [main] : []), ...pinned, ...others].map(
      (mate): SidebarMateEntry => ({ where: "here", mate }),
    ),
    ...sessions.flatMap(remoteEntries),
  ];
}

/** Opens another computer's mate on that computer's Mates page. */
export function openRemoteMate(entry: {
  readonly session: WorkspaceSession;
  readonly mate: Pick<Mate, "id" | "kind">;
}): void {
  openWorkspacePath(entry.session, remoteMatePath(entry.mate));
}

/** Opens a listed mate: this computer's on its Mates page, another's on that computer. */
export function openSidebarMate(
  entry: SidebarMateEntry,
  openHere: (mate: Pick<Mate, "id" | "kind">) => void,
): void {
  if (entry.where === "here") openHere(entry.mate);
  else openRemoteMate(entry);
}
