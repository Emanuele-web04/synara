import { describe, expect, it } from "vitest";

import {
  mateGlobSpecificity,
  projectsOwnedBy,
  resolveMateOwner,
  type RoutableMate,
} from "./mateRouting.ts";

const mate = (
  id: string,
  projects: "all" | readonly string[],
  paths: readonly string[] = [],
  kind: "main" | "mate" = "mate",
): RoutableMate => ({ id, kind, scope: { projects, paths } });

const ownerOf = (mates: readonly RoutableMate[], projectId: string, paths: string[] = []) =>
  resolveMateOwner({ mates, projectId, paths }).ownerId;

describe("resolveMateOwner", () => {
  it("gives a project's work to the mate whose scope names it, never to SynMate", () => {
    const mates = [mate("main", "all", [], "main"), mate("app", ["p1"]), mate("site", ["p2"])];
    expect(ownerOf(mates, "p1")).toBe("app");
    expect(ownerOf(mates, "p2")).toBe("site");
    expect(resolveMateOwner({ mates, projectId: "p3" })).toEqual({
      ownerId: null,
      reason: "none",
      tied: [],
    });
    // A scope of "all" fits everywhere alike: it owns no project as a whole.
    const more = [...mates, mate("everywhere", "all")];
    expect(resolveMateOwner({ mates: more, projectId: "p1" })).toMatchObject({
      ownerId: "app",
      reason: "project",
    });
    expect(ownerOf(more, "p3")).toBeNull();
  });

  it("routes named paths to the mate whose glob covers them, the most specific first", () => {
    const mates = [
      mate("front", ["p1"], ["apps/web/**"]),
      mate("ui", ["p1"], ["apps/web/ui/"]),
      mate("back", ["p1"], ["apps/server"]),
      mate("whole", ["p1"]),
    ];
    expect(ownerOf(mates, "p1", ["apps/web/src/main.ts"])).toBe("front");
    expect(ownerOf(mates, "p1", ["apps/web/ui/button.tsx"])).toBe("ui");
    expect(ownerOf(mates, "p1", ["apps/server/index.ts"])).toBe("back");
    // A folder counts when the glob covers what is inside it.
    expect(ownerOf(mates, "p1", ["apps/web"])).toBe("front");
    // A path no glob covers, or no path at all: the mate of the whole repository.
    expect(ownerOf(mates, "p1", ["README.md"])).toBe("whole");
    expect(ownerOf(mates, "p1")).toBe("whole");
    // Without it, work naming no path belongs to no path-scoped mate.
    expect(ownerOf(mates.slice(0, 3), "p1")).toBeNull();
  });

  it('lets a glob of an "all" scope own its paths, after one that names the project', () => {
    const mates = [mate("docs", "all", ["docs/**"]), mate("app", ["p1"])];
    expect(resolveMateOwner({ mates, projectId: "p1", paths: ["docs/a.md"] })).toMatchObject({
      ownerId: "docs",
      reason: "path",
    });
    expect(ownerOf(mates, "p1")).toBe("app");
    const named = [...mates, mate("p1-docs", ["p1"], ["docs/**"])];
    expect(ownerOf(named, "p1", ["docs/a.md"])).toBe("p1-docs");
  });

  it("leaves equal fits to SynMate and names them", () => {
    const mates = [mate("a", ["p1"]), mate("b", ["p1", "p2"])];
    expect(resolveMateOwner({ mates, projectId: "p1" })).toEqual({
      ownerId: null,
      reason: "tie",
      tied: ["a", "b"],
    });
    expect(ownerOf(mates, "p2")).toBe("b");
    const globs = [mate("web", ["p1"], ["web/**"]), mate("web2", ["p1"], ["web/"])];
    expect(ownerOf(globs, "p1", ["web/index.html"])).toBeNull();
  });

  it("counts the literal folders of a glob", () => {
    expect(mateGlobSpecificity("apps/web/**")).toBe(2);
    expect(mateGlobSpecificity("./apps/web/ui/")).toBe(3);
    expect(mateGlobSpecificity("**/*.ts")).toBe(0);
    expect(mateGlobSpecificity("src/*.ts")).toBe(1);
  });
});

describe("projectsOwnedBy", () => {
  it("lists the whole projects each mate owns, in the given order", () => {
    const mates = [
      mate("main", "all", [], "main"),
      mate("app", ["p1", "p3"]),
      mate("front", ["p2"], ["web/**"]),
      mate("tie-a", ["p4"]),
      mate("tie-b", ["p4"]),
      mate("everywhere", "all"),
    ];
    const owned = projectsOwnedBy({ mates, projectIds: ["p3", "p1", "p2", "p4", "p5"] });
    expect(owned.get("app")).toEqual(["p3", "p1"]);
    expect(owned.has("front")).toBe(false);
    expect(owned.has("tie-a")).toBe(false);
    expect(owned.has("main")).toBe(false);
    expect(owned.has("everywhere")).toBe(false);
  });
});
