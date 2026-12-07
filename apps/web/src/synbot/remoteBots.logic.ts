// FILE: remoteBots.logic.ts
// Purpose: Where another computer's bot opens and which one its page shows: the controlling
//          window shows a connected computer's SynBot page at
//          `/remote?environment=<id>&path=/synbot?bot=<id>` (SynBot itself without `bot`).
// Layer: SynBot logic
// Exports: remoteSelection, remoteBotPath, sidebarBotOrder, openRemoteBot, openSidebarBot,
//          SidebarBotEntry

import type { Bot } from "@synara/contracts";

import type { WorkspaceBotSummary } from "~/lib/hosts/workspaceFrame";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { synbotPageSearch } from "./synbotNotifications.logic";
import { botNeedsYou, orderedBots } from "./synbotState.logic";

/** Which remote bot the page shows: `/remote?environment=…&path=/synbot?bot=…`. */
export function remoteSelection(
  pathname: string,
  searchStr: string,
): { readonly environmentId: string; readonly botId: string | null } | null {
  if (pathname !== "/remote") return null;
  const params = new URLSearchParams(searchStr);
  const environmentId = params.get("environment");
  const path = params.get("path") ?? "";
  if (!environmentId || !path.startsWith("/synbot")) return null;
  const query = path.split("?")[1] ?? "";
  return { environmentId, botId: new URLSearchParams(query).get("bot") };
}

export function remoteBotPath(bot: Pick<Bot, "id" | "kind">): string {
  const search = synbotPageSearch(bot);
  return search.bot ? `/synbot?bot=${encodeURIComponent(search.bot)}` : "/synbot";
}

/** SynBot and pinned bots show as tiles. */
const isTile = (entry: SidebarBotEntry) => entry.bot.kind === "main" || entry.bot.pinned;

/** A bot as the SynBot sidebar lists it: on this computer, or on a connected one. */
export type SidebarBotEntry =
  | { readonly where: "here"; readonly bot: Bot }
  | {
      readonly where: "remote";
      readonly bot: WorkspaceBotSummary;
      readonly session: WorkspaceSession;
      readonly host: string;
    };

/** Every computer's bots in the sidebar's order: tiles (this computer's SynBot and pinned bots,
 * then the other computers'), then rows. Rows that wait on the user ("Needs you": an approval,
 * a question, a proposal) come first, then the rest; each part lists this computer's, then the
 * other computers'. The group is derived: a row returns to its place when the wait ends. Tiles
 * keep their place and their amber dot. Cmd-1..9 and Cmd-K follow `tiles` then `rows`. */
export function sidebarBotOrder(
  bots: readonly Bot[],
  sessions: readonly WorkspaceSession[],
): {
  readonly tiles: SidebarBotEntry[];
  /** `needsYou` then `rest`. */
  readonly rows: SidebarBotEntry[];
  readonly needsYou: SidebarBotEntry[];
  readonly rest: SidebarBotEntry[];
} {
  const { main, pinned, others } = orderedBots(bots);
  const remote = sessions.flatMap((session) =>
    (session.summary?.bots ?? []).map(
      (bot): SidebarBotEntry => ({ where: "remote", bot, session, host: session.host.hostName }),
    ),
  );
  const allRows = [
    ...others.map((bot): SidebarBotEntry => ({ where: "here", bot })),
    ...remote.filter((entry) => !isTile(entry)),
  ];
  const needsYou = allRows.filter((entry) => botNeedsYou(entry.bot));
  const rest = allRows.filter((entry) => !botNeedsYou(entry.bot));
  return {
    tiles: [
      ...[...(main ? [main] : []), ...pinned].map(
        (bot): SidebarBotEntry => ({ where: "here", bot }),
      ),
      ...remote.filter(isTile),
    ],
    rows: [...needsYou, ...rest],
    needsYou,
    rest,
  };
}

/** Opens another computer's bot on that computer's SynBot page. */
export function openRemoteBot(entry: {
  readonly session: WorkspaceSession;
  readonly bot: Pick<Bot, "id" | "kind">;
}): void {
  openWorkspacePath(entry.session, remoteBotPath(entry.bot));
}

/** Opens a listed bot: this computer's on its SynBot page, another's on that computer. */
export function openSidebarBot(
  entry: SidebarBotEntry,
  openHere: (bot: Pick<Bot, "id" | "kind">) => void,
): void {
  if (entry.where === "here") openHere(entry.bot);
  else openRemoteBot(entry);
}
