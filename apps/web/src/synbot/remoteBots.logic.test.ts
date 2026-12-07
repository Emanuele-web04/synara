import { type Bot, ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { remoteBotPath, remoteSelection, sidebarBotOrder } from "./remoteBots.logic";

const local = (id: string, kind: "main" | "bot", pinned = false) =>
  ({ id, kind, name: id, pinned }) as unknown as Bot;
const remote = (id: string, kind: "main" | "bot", pinned = false) => ({
  id,
  kind,
  name: id,
  pinned,
});

describe("remote bots", () => {
  it("opens SynBot without a bot and any other bot by id", () => {
    expect(remoteBotPath({ id: ProjectId.makeUnsafe("main"), kind: "main" })).toBe("/synbot");
    expect(remoteBotPath({ id: ProjectId.makeUnsafe("b 1"), kind: "bot" })).toBe(
      "/synbot?bot=b%201",
    );
  });

  it("reads which remote bot the page shows", () => {
    const search = new URLSearchParams({ environment: "env-1", path: "/synbot?bot=b%201" });
    expect(remoteSelection("/remote", search.toString())).toEqual({
      environmentId: "env-1",
      botId: "b 1",
    });
    expect(
      remoteSelection(
        "/remote",
        new URLSearchParams({ environment: "e", path: "/synbot" }).toString(),
      ),
    ).toEqual({ environmentId: "e", botId: null });
    expect(
      remoteSelection("/remote", new URLSearchParams({ environment: "e", path: "/t1" }).toString()),
    ).toBeNull();
    expect(remoteSelection("/synbot", "")).toBeNull();
  });

  it("orders every computer's bots as the sidebar lists them", () => {
    const session = {
      host: { hostName: "Mac mini" },
      summary: {
        bots: [remote("r-main", "main"), remote("r-pin", "bot", true), remote("r-1", "bot")],
      },
    } as unknown as WorkspaceSession;
    const { tiles, rows } = sidebarBotOrder(
      [local("b-1", "bot"), local("main", "main"), local("pin", "bot", true)],
      [session],
    );
    expect(tiles.map((entry) => entry.bot.id)).toEqual(["main", "pin", "r-main", "r-pin"]);
    expect(rows.map((entry) => entry.bot.id)).toEqual(["b-1", "r-1"]);
    expect(rows[1]).toMatchObject({ where: "remote", host: "Mac mini" });
  });
});
