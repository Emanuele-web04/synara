// FILE: mateHubs.test.ts
// Purpose: Which Hubs the Hubs UI lists next to SynMate: every Hub but the mates, and none until
//          SynMate's first snapshot says which Hubs are mates.
// Layer: SynMate state tests

import { ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { mateProjectIdsOf, withoutMateHubs } from "./mateHubs";

const hub = ProjectId.makeUnsafe("hub");
const mate = ProjectId.makeUnsafe("mate");
const projects = [{ id: hub }, { id: mate }];

describe("mate Hubs", () => {
  it("are unknown until SynMate has loaded", () => {
    expect(mateProjectIdsOf("idle", [{ id: mate }])).toBeNull();
    expect(mateProjectIdsOf("loading", [{ id: mate }])).toBeNull();
    expect(withoutMateHubs(projects, null)).toEqual([]);
  });

  it("leave the Hubs UI once known", () => {
    const ids = mateProjectIdsOf("ready", [{ id: mate }]);
    expect(withoutMateHubs(projects, ids)).toEqual([{ id: hub }]);
  });

  it("are none where the host has no SynMate", () => {
    expect(withoutMateHubs(projects, mateProjectIdsOf("unavailable", []))).toEqual(projects);
  });
});
