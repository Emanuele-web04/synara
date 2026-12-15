import type { Mate } from "@synara/contracts";

import type { WorkspaceMateSummary } from "~/lib/hosts/workspaceFrame";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { matesPageSearch } from "./matesNotifications.logic";
import { mateNeedsYou, orderedMates } from "./matesState.logic";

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

const isTile = (entry: SidebarMateEntry) => entry.mate.kind === "main" || entry.mate.pinned;

export type SidebarMateEntry =
  | { readonly where: "here"; readonly mate: Mate }
  | {
      readonly where: "remote";
      readonly mate: WorkspaceMateSummary;
      readonly session: WorkspaceSession;
      readonly host: string;
    };

/** Every computer's mates in the sidebar's order: tiles (this computer's SynMate and pinned mates,
 * then the other computers'), then rows. Rows that wait on the user ("Needs you": an approval,
 * a question, a proposal) come first, then the rest; each part lists this computer's, then the
 * other computers'. The group is derived: a row returns to its place when the wait ends. Tiles
 * keep their place and their amber dot. Cmd-1..9 and Cmd-K follow `tiles` then `rows`. */
export function sidebarMateOrder(
  mates: readonly Mate[],
  sessions: readonly WorkspaceSession[],
): {
  readonly tiles: SidebarMateEntry[];
  readonly rows: SidebarMateEntry[];
  readonly needsYou: SidebarMateEntry[];
  readonly rest: SidebarMateEntry[];
} {
  const { main, pinned, others } = orderedMates(mates);
  const remote = sessions.flatMap((session) =>
    (session.summary?.mates ?? []).map(
      (mate): SidebarMateEntry => ({ where: "remote", mate, session, host: session.host.hostName }),
    ),
  );
  const allRows = [
    ...others.map((mate): SidebarMateEntry => ({ where: "here", mate })),
    ...remote.filter((entry) => !isTile(entry)),
  ];
  const needsYou = allRows.filter((entry) => mateNeedsYou(entry.mate));
  const rest = allRows.filter((entry) => !mateNeedsYou(entry.mate));
  return {
    tiles: [
      ...[...(main ? [main] : []), ...pinned].map(
        (mate): SidebarMateEntry => ({ where: "here", mate }),
      ),
      ...remote.filter(isTile),
    ],
    rows: [...needsYou, ...rest],
    needsYou,
    rest,
  };
}

export function openRemoteMate(entry: {
  readonly session: WorkspaceSession;
  readonly mate: Pick<Mate, "id" | "kind">;
}): void {
  openWorkspacePath(entry.session, remoteMatePath(entry.mate));
}

export function openSidebarMate(
  entry: SidebarMateEntry,
  openHere: (mate: Pick<Mate, "id" | "kind">) => void,
): void {
  if (entry.where === "here") openHere(entry.mate);
  else openRemoteMate(entry);
}
