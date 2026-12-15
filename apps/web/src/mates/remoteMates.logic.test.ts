import { type Mate, ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { WorkspaceSession } from "~/lib/hosts/workspaceSessions";

import {
  type SidebarMateEntry,
  everySidebarMate,
  remoteMatePath,
  remoteSelection,
  sidebarMateLayout,
} from "./remoteMates.logic";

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

const session = (hostId: string, hostName: string, mates: ReturnType<typeof remote>[]) =>
  ({ host: { hostId, hostName }, summary: { mates } }) as unknown as WorkspaceSession;
const ids = (entries: readonly SidebarMateEntry[]) => entries.map((entry) => entry.mate.id);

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

  it("lists one computer as tiles, then rows, with no filter to offer", () => {
    const layout = sidebarMateLayout(
      [local("b-1", "mate"), local("main", "main"), local("pin", "mate", true)],
      // A connected computer that publishes no mates (SynMate off there) is not listed.
      [{ host: { hostId: "h-0", hostName: "Mac Pro" } } as unknown as WorkspaceSession],
      { scope: "computer:h-0" },
    );
    expect(layout.computers).toEqual([]);
    expect(layout.scope).toBe("here");
    expect(ids(layout.tiles)).toEqual(["main", "pin"]);
    expect(ids(layout.rest)).toEqual(["b-1"]);
    expect(ids(layout.order)).toEqual(["main", "pin", "b-1"]);
  });

  it("lists the rows waiting on the user first, and tiles where they are", () => {
    const { tiles, needsYou, rest, order } = sidebarMateLayout(
      [
        local("a", "mate", false, "working"),
        local("b", "mate", false, "waiting"),
        local("c", "mate"),
        local("pin", "mate", true, "waiting"),
      ],
      [],
    );
    expect(ids(needsYou)).toEqual(["b"]);
    expect(ids(rest)).toEqual(["a", "c"]);
    // A pinned mate that waits stays a tile (with its amber dot), never a "Needs you" row.
    expect(ids(tiles)).toEqual(["pin"]);
    expect(ids(order)).toEqual(["pin", "b", "a", "c"]);
  });

  it("returns a row to its place once the wait ends", () => {
    const waiting = sidebarMateLayout(
      [local("a", "mate"), local("b", "mate", false, "waiting"), local("c", "mate")],
      [],
    );
    expect(ids(waiting.order)).toEqual(["b", "a", "c"]);
    const answered = sidebarMateLayout(
      [local("a", "mate"), local("b", "mate"), local("c", "mate")],
      [],
    );
    expect(answered.needsYou).toEqual([]);
    expect(ids(answered.order)).toEqual(["a", "b", "c"]);
  });

  const mini = session("h-1", "Mac mini", [
    remote("r-1", "mate"),
    remote("r-pin", "mate", true),
    remote("r-main", "main"),
    remote("r-2", "mate", false, "waiting"),
  ]);
  const here = [local("b-1", "mate"), local("main", "main"), local("pin", "mate", true)];

  it("lists this computer alone by default, with the others in its filter", () => {
    const layout = sidebarMateLayout(here, [mini]);
    expect(layout.scope).toBe("here");
    expect(layout.computers).toEqual([
      { scope: "computer:h-1", hostId: "h-1", host: "Mac mini", needsYou: true },
    ]);
    expect(layout.hereNeedsYou).toBe(false);
    // Another computer's mates never mix in: no second SynMate, no row from there.
    expect(ids(layout.order)).toEqual(["main", "pin", "b-1"]);
    expect(layout.order.every((entry) => entry.where === "here")).toBe(true);
  });

  it("lists a connected computer alone through the filter, as it lists itself", () => {
    const onlyMini = sidebarMateLayout(here, [mini], { scope: "computer:h-1" });
    expect(onlyMini.scope).toBe("computer:h-1");
    expect(onlyMini.computers).toHaveLength(1);
    // Its SynMate and pinned mates stay tiles, on top.
    expect(ids(onlyMini.tiles)).toEqual(["r-main", "r-pin"]);
    expect(ids(onlyMini.needsYou)).toEqual(["r-2"]);
    expect(ids(onlyMini.rest)).toEqual(["r-1"]);
    expect(ids(onlyMini.order)).toEqual(["r-main", "r-pin", "r-2", "r-1"]);
    expect(onlyMini.order.every((entry) => entry.where === "remote")).toBe(true);
  });

  it("keeps a connected computer's waiting SynMate and pinned mates as its tiles", () => {
    const layout = sidebarMateLayout(
      here,
      [
        session("h-1", "Mac mini", [
          remote("r-main", "main", false, "waiting"),
          remote("r-pin", "mate", true, "waiting"),
        ]),
      ],
      { scope: "computer:h-1" },
    );
    expect(layout.needsYou).toEqual([]);
    expect(ids(layout.tiles)).toEqual(["r-main", "r-pin"]);
    expect(layout.computers[0]!.needsYou).toBe(true);
  });

  it("lists this computer again once the filtered one is gone", () => {
    const layout = sidebarMateLayout(here, [mini], { scope: "computer:gone" });
    expect(layout.scope).toBe("here");
    expect(ids(layout.order)).toEqual(["main", "pin", "b-1"]);
  });

  it("says a computer is alone only while its SynMate is its one mate", () => {
    const onlyMain = [local("main", "main")];
    const studio = session("h-2", "Mac Studio", [remote("s-main", "main")]);
    // Another computer's mates do not make this computer's SynMate less alone.
    expect(sidebarMateLayout(onlyMain, [mini]).alone).toBe(true);
    expect(sidebarMateLayout(onlyMain, []).alone).toBe(true);
    // A pinned mate is a mate: the case that used to read "No mates yet".
    expect(sidebarMateLayout([...onlyMain, local("pin", "mate", true)], [mini]).alone).toBe(false);
    expect(sidebarMateLayout(here, [studio]).alone).toBe(false);
    expect(sidebarMateLayout(here, [studio], { scope: "computer:h-2" }).alone).toBe(true);
    expect(sidebarMateLayout([], []).alone).toBe(false);
  });

  it("gives Cmd-K every computer's mates, this computer's first", () => {
    expect(ids(everySidebarMate(here, [mini]))).toEqual([
      "main",
      "pin",
      "b-1",
      "r-main",
      "r-pin",
      "r-1",
      "r-2",
    ]);
  });
});
