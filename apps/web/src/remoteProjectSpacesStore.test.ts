// FILE: remoteProjectSpacesStore.test.ts
// Purpose: A Space pin owns only the unassigned marker it wrote; a deliberate one survives.

import { ProjectId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkoutKey } from "./lib/projectCatalog/model";
import { useRemoteProjectSpacesStore } from "./remoteProjectSpacesStore";

const checkout = { environmentId: "remote-host", projectId: "project-1" as ProjectId };
const key = checkoutKey(checkout);

describe("useRemoteProjectSpacesStore", () => {
  beforeEach(() => {
    useRemoteProjectSpacesStore.setState(useRemoteProjectSpacesStore.getInitialState(), true);
  });

  afterEach(() =>
    useRemoteProjectSpacesStore.setState(useRemoteProjectSpacesStore.getInitialState(), true),
  );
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
