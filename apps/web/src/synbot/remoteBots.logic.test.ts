import { type Bot, ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { remoteBotPath, remoteSelection, sidebarBotOrder } from "./remoteBots.logic";

type Status = Bot["status"];
const local = (id: string, kind: "main" | "bot", pinned = false, status: Status = "idle") =>
  ({ id, kind, name: id, pinned, status }) as unknown as Bot;
const remote = (id: string, kind: "main" | "bot", pinned = false, status: Status = "idle") => ({
  id,
  kind,
  name: id,
  pinned,
  status,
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

  it("lists the rows waiting on the user first, and tiles where they are", () => {
    const session = {
      host: { hostName: "Mac mini" },
      summary: {
        bots: [remote("r-1", "bot"), remote("r-2", "bot", false, "waiting")],
      },
    } as unknown as WorkspaceSession;
    const { tiles, rows, needsYou, rest } = sidebarBotOrder(
      [
        local("a", "bot", false, "working"),
        local("b", "bot", false, "waiting"),
        local("c", "bot"),
        local("pin", "bot", true, "waiting"),
      ],
      [session],
    );
    expect(needsYou.map((entry) => entry.bot.id)).toEqual(["b", "r-2"]);
    expect(rest.map((entry) => entry.bot.id)).toEqual(["a", "c", "r-1"]);
    expect(rows.map((entry) => entry.bot.id)).toEqual(["b", "r-2", "a", "c", "r-1"]);
    // A pinned bot that waits stays a tile (with its amber dot), never a "Needs you" row.
    expect(tiles.map((entry) => entry.bot.id)).toEqual(["pin"]);
  });

  it("returns a row to its place once the wait ends", () => {
    const waiting = sidebarBotOrder(
      [local("a", "bot"), local("b", "bot", false, "waiting"), local("c", "bot")],
      [],
    );
    expect(waiting.rows.map((entry) => entry.bot.id)).toEqual(["b", "a", "c"]);
    const answered = sidebarBotOrder([local("a", "bot"), local("b", "bot"), local("c", "bot")], []);
    expect(answered.needsYou).toEqual([]);
    expect(answered.rows.map((entry) => entry.bot.id)).toEqual(["a", "b", "c"]);
  });
});
