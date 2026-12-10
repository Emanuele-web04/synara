import { type Mate, ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import { remoteMatePath, remoteSelection, sidebarMateOrder } from "./remoteMates.logic";

type Status = Mate["status"];
const local = (id: string, kind: "main" | "mate", pinned = false, status: Status = "idle") =>
  ({ id, kind, name: id, pinned, status }) as unknown as Mate;
const remote = (id: string, kind: "main" | "mate", pinned = false, status: Status = "idle") => ({
  id,
  kind,
  name: id,
  pinned,
  status,
});

describe("remote mates", () => {
  it("opens SynMate without a mate and any other mate by id", () => {
    expect(remoteMatePath({ id: ProjectId.makeUnsafe("main"), kind: "main" })).toBe("/mates");
    expect(remoteMatePath({ id: ProjectId.makeUnsafe("b 1"), kind: "mate" })).toBe(
      "/mates?mate=b%201",
    );
  });

  it("reads which remote mate the page shows", () => {
    const search = new URLSearchParams({ environment: "env-1", path: "/mates?mate=b%201" });
    expect(remoteSelection("/remote", search.toString())).toEqual({
      environmentId: "env-1",
      mateId: "b 1",
    });
    expect(
      remoteSelection(
        "/remote",
        new URLSearchParams({ environment: "e", path: "/mates" }).toString(),
      ),
    ).toEqual({ environmentId: "e", mateId: null });
    expect(
      remoteSelection("/remote", new URLSearchParams({ environment: "e", path: "/t1" }).toString()),
    ).toBeNull();
    expect(remoteSelection("/mates", "")).toBeNull();
  });

  it("orders every computer's mates as the sidebar lists them", () => {
    const session = {
      host: { hostName: "Mac mini" },
      summary: {
        mates: [remote("r-main", "main"), remote("r-pin", "mate", true), remote("r-1", "mate")],
      },
    } as unknown as WorkspaceSession;
    const { tiles, rows } = sidebarMateOrder(
      [local("b-1", "mate"), local("main", "main"), local("pin", "mate", true)],
      [session],
    );
    expect(tiles.map((entry) => entry.mate.id)).toEqual(["main", "pin", "r-main", "r-pin"]);
    expect(rows.map((entry) => entry.mate.id)).toEqual(["b-1", "r-1"]);
    expect(rows[1]).toMatchObject({ where: "remote", host: "Mac mini" });
  });

  it("lists the rows waiting on the user first, and tiles where they are", () => {
    const session = {
      host: { hostName: "Mac mini" },
      summary: {
        mates: [remote("r-1", "mate"), remote("r-2", "mate", false, "waiting")],
      },
    } as unknown as WorkspaceSession;
    const { tiles, rows, needsYou, rest } = sidebarMateOrder(
      [
        local("a", "mate", false, "working"),
        local("b", "mate", false, "waiting"),
        local("c", "mate"),
        local("pin", "mate", true, "waiting"),
      ],
      [session],
    );
    expect(needsYou.map((entry) => entry.mate.id)).toEqual(["b", "r-2"]);
    expect(rest.map((entry) => entry.mate.id)).toEqual(["a", "c", "r-1"]);
    expect(rows.map((entry) => entry.mate.id)).toEqual(["b", "r-2", "a", "c", "r-1"]);
    // A pinned mate that waits stays a tile (with its amber dot), never a "Needs you" row.
    expect(tiles.map((entry) => entry.mate.id)).toEqual(["pin"]);
  });

  it("returns a row to its place once the wait ends", () => {
    const waiting = sidebarMateOrder(
      [local("a", "mate"), local("b", "mate", false, "waiting"), local("c", "mate")],
      [],
    );
    expect(waiting.rows.map((entry) => entry.mate.id)).toEqual(["b", "a", "c"]);
    const answered = sidebarMateOrder(
      [local("a", "mate"), local("b", "mate"), local("c", "mate")],
      [],
    );
    expect(answered.needsYou).toEqual([]);
    expect(answered.rows.map((entry) => entry.mate.id)).toEqual(["a", "b", "c"]);
  });
});
