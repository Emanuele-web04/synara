// FILE: remoteProjectSpacesStore.test.ts
// Purpose: A Space pin owns only the unassigned marker it wrote; a deliberate one survives.

import { ProjectId, SpaceId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutKey } from "./lib/projectCatalog/model";
import { useRemoteProjectSpacesStore } from "./remoteProjectSpacesStore";

const checkout = { environmentId: "remote-host", projectId: "project-1" as ProjectId };
const key = checkoutKey(checkout);

vi.mock("./lib/hosts/executionStorage", async () => ({
  getExecutionStorage: (await import("./lib/storage")).createMemoryStorage,
}));

describe("useRemoteProjectSpacesStore", () => {
  beforeEach(() => {
    useRemoteProjectSpacesStore.setState(useRemoteProjectSpacesStore.getInitialState(), true);
  });

  afterEach(() =>
    useRemoteProjectSpacesStore.setState(useRemoteProjectSpacesStore.getInitialState(), true),
  );
  it("moves a pinned checkout between Spaces and back to Projects, including on deletion", () => {
    const work = SpaceId.makeUnsafe("work");
    const personal = SpaceId.makeUnsafe("personal");
    const store = useRemoteProjectSpacesStore.getState();
    store.assignSpace(checkout, work);
    store.togglePin(key, work);
    const persisted = () =>
      useRemoteProjectSpacesStore.persist.getOptions().partialize!(
        useRemoteProjectSpacesStore.getState(),
      );
    for (const spaceId of [personal, null, work]) {
      store.assignSpace(checkout, spaceId);
      expect(persisted()).toMatchObject({
        spaceByCheckout: { [key]: spaceId },
        pinnedSpaceByCheckout: { [key]: spaceId },
      });
    }
    store.reconcileSpaces(new Set([personal]));
    expect(persisted()).toMatchObject({
      spaceByCheckout: { [key]: null },
      pinnedSpaceByCheckout: { [key]: null },
    });
  });

  it("forgets only the removed checkout including a temporary pin marker", () => {
    const other = checkoutKey({ ...checkout, environmentId: "another-host" });
    const store = useRemoteProjectSpacesStore.getState();
    store.togglePin(key, null);
    store.togglePin(other, null);
    store.forgetCheckout(key);
    const remaining = useRemoteProjectSpacesStore.getState();
    expect(remaining.spaceByCheckout).toEqual({ [other]: null });
    expect(remaining.pinnedSpaceByCheckout).toEqual({ [other]: null });
    expect(remaining.pinnedUnassignedByCheckout).toEqual({ [other]: true });
  });

  it("clears the unassigned marker a pin wrote", () => {
    useRemoteProjectSpacesStore.getState().togglePin(key, null);
    expect(useRemoteProjectSpacesStore.getState().spaceByCheckout[key]).toBeNull();

    useRemoteProjectSpacesStore.getState().togglePin(key, null);
    expect(useRemoteProjectSpacesStore.getState().spaceByCheckout[key]).toBeUndefined();
    expect(useRemoteProjectSpacesStore.getState().pinnedUnassignedByCheckout[key]).toBeUndefined();
  });

  it("keeps an Unassigned the user assigned through a pin and unpin", () => {
    useRemoteProjectSpacesStore.getState().assignSpace(checkout, null);
    useRemoteProjectSpacesStore.getState().togglePin(key, null);
    useRemoteProjectSpacesStore.getState().togglePin(key, null);

    expect(useRemoteProjectSpacesStore.getState().spaceByCheckout[key]).toBeNull();
  });
});
