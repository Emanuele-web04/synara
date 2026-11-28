// FILE: designCanvasAccess.test.ts
// Purpose: The canvas gate: Synara Pro or the development opt-in, the stable refusal, access
//          change notifications, and the library store refusing writes without either.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DESIGN_CANVAS_PRO_REQUIRED_CODE,
  DESIGN_CANVAS_PRO_REQUIRED_MESSAGE,
  WsRpcError,
} from "@synara/contracts";
import {
  SYNARA_BETA_BUNDLE_ID,
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_DEVELOPMENT_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeCanvasLibraryStore } from "./canvasLibraryStore";
import {
  designCanvasAccess,
  designCanvasOptIn,
  DESIGN_CANVAS_OPT_IN_ENV,
  isDesignCanvasEnabled,
  onDesignCanvasAccessChange,
  requireDesignCanvas,
} from "./designCanvasAccess";
import {
  emitProEntitlementChange,
  registerProEntitlement,
  type ProEntitlementSource,
} from "./proEntitlementRegistry";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  registerProEntitlement(undefined);
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** A Pro source whose answer the test flips. */
function proSource(initial: boolean) {
  const state = { pro: initial };
  const source: ProEntitlementSource = {
    current: () =>
      state.pro
        ? { pro: true, reason: "pro", validUntil: null }
        : { pro: false, reason: "not-subscribed", validUntil: null },
    refresh: async () => {},
    signedOut: () => {},
    observe: () => {},
  };
  return { state, source };
}

describe("design canvas access", () => {
  it("honours SYNARA_DESIGN_CANVAS=1 only on development and non-desktop hosts", () => {
    expect(designCanvasOptIn({})).toBe(false);
    expect(designCanvasOptIn({ [DESIGN_CANVAS_OPT_IN_ENV]: "1" })).toBe(true);
    expect(designCanvasOptIn({ [DESIGN_CANVAS_OPT_IN_ENV]: "true" })).toBe(false);
    expect(
      designCanvasOptIn({
        [DESIGN_CANVAS_OPT_IN_ENV]: "1",
        [SYNARA_DESKTOP_BUNDLE_ID_ENV]: SYNARA_DEVELOPMENT_BUNDLE_ID,
      }),
    ).toBe(true);
    for (const bundleId of [
      SYNARA_PRODUCTION_BUNDLE_ID,
      SYNARA_BETA_BUNDLE_ID,
      SYNARA_CANARY_BUNDLE_ID,
      SYNARA_REMOTE_BUNDLE_ID,
    ])
      expect(
        designCanvasOptIn({
          [DESIGN_CANVAS_OPT_IN_ENV]: "1",
          [SYNARA_DESKTOP_BUNDLE_ID_ENV]: bundleId,
        }),
        bundleId,
      ).toBe(false);
  });

  it("is locked with nothing registered, and follows Synara Pro on Stable and Beta", () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    expect(isDesignCanvasEnabled()).toBe(false);
    expect(designCanvasAccess()).toEqual({ access: "locked" });
    for (const bundleId of [SYNARA_PRODUCTION_BUNDLE_ID, SYNARA_BETA_BUNDLE_ID]) {
      vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
      vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
      const { state, source } = proSource(false);
      registerProEntitlement(source);
      expect(designCanvasAccess(), bundleId).toEqual({ access: "locked" });
      state.pro = true;
      expect(designCanvasAccess(), bundleId).toEqual({ access: "granted" });
    }
  });

  it("refuses with the stable PRO_REQUIRED error the web recognises", () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    let refusal: unknown;
    try {
      requireDesignCanvas();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(WsRpcError);
    expect(refusal).toMatchObject({
      code: DESIGN_CANVAS_PRO_REQUIRED_CODE,
      message: "Synara Design requires Synara Alto (Pro).",
      retryable: false,
    });
    expect(DESIGN_CANVAS_PRO_REQUIRED_MESSAGE).toBe("Synara Design requires Synara Alto (Pro).");
    registerProEntitlement(proSource(true).source);
    expect(() => requireDesignCanvas()).not.toThrow();
  });

  it("notifies only when access flips", () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    const { state, source } = proSource(false);
    registerProEntitlement(source);
    const listener = vi.fn();
    const unsubscribe = onDesignCanvasAccessChange(listener);
    emitProEntitlementChange();
    expect(listener).not.toHaveBeenCalled();
    state.pro = true;
    emitProEntitlementChange();
    emitProEntitlementChange();
    expect(listener.mock.calls).toEqual([[{ access: "granted" }]]);
    registerProEntitlement(undefined);
    expect(listener.mock.calls.at(-1)).toEqual([{ access: "locked" }]);
    unsubscribe();
    registerProEntitlement(source);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("canvas library store without Synara Pro", () => {
  it("refuses every write and leaves the saved works untouched until Pro returns", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "synara-canvas-locked-"));
    directories.push(directory);
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    const { state, source } = proSource(true);
    registerProEntitlement(source);
    const store = makeCanvasLibraryStore(directory);
    await store.create({ id: "work", title: "Work" });
    const libraryDir = path.join(directory, "design-canvases", "library");
    const [file] = await readdir(libraryDir);
    const saved = await readFile(path.join(libraryDir, file!), "utf8");

    state.pro = false;
    for (const write of [
      () => store.create({ id: "second", title: "Second" }),
      () => store.update({ id: "work", title: "Renamed" }),
      () => store.createFolder({ id: "folder", title: "Folder" }),
      () => store.duplicate({ workId: "work", id: "copy", title: "Copy" }),
    ])
      await expect(write()).rejects.toMatchObject({ code: DESIGN_CANVAS_PRO_REQUIRED_CODE });
    expect(await readdir(libraryDir)).toEqual([file]);
    expect(await readFile(path.join(libraryDir, file!), "utf8")).toBe(saved);

    state.pro = true;
    expect((await store.get("work")).title).toBe("Work");
    await store.update({ id: "work", title: "Renamed" });
    expect((await store.get("work")).title).toBe("Renamed");
  });
});
