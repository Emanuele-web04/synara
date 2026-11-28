// FILE: betaFeatureGate.test.ts
// Purpose: Verify the server host's shared feature policy: UI locale has no server mutation RPC,
//          and Canvas follows Synara Pro on every flavor, adding no turn context without it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadId } from "@synara/contracts";
import {
  SYNARA_BETA_BUNDLE_ID,
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_PRODUCTION_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import { CHINESE_UI_BETA_FEATURE, DESIGN_CANVAS_BETA_FEATURE } from "@synara/shared/betaFeatures";
import { DESIGN_CANVAS_OPT_IN_ENV } from "./designCanvasAccess";
import { registerProEntitlement, type ProEntitlementSource } from "./proEntitlementRegistry";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  registerProEntitlement(undefined);
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

it.each([
  [SYNARA_PRODUCTION_BUNDLE_ID, false],
  [SYNARA_BETA_BUNDLE_ID, true],
] as const)(
  "uses the host bundle identity for Chinese UI feature availability (%s)",
  async (bundleId, enabled) => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
    vi.resetModules();
    const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
    expect(isServerBetaFeatureEnabled(CHINESE_UI_BETA_FEATURE)).toBe(enabled);
  },
);

const proSource = (pro: boolean): ProEntitlementSource => ({
  current: () =>
    pro
      ? { pro: true, reason: "pro", validUntil: null }
      : { pro: false, reason: "not-subscribed", validUntil: null },
  refresh: async () => {},
  signedOut: () => {},
  observe: () => {},
});

it.each([
  [SYNARA_PRODUCTION_BUNDLE_ID, false],
  [SYNARA_PRODUCTION_BUNDLE_ID, true],
  [SYNARA_BETA_BUNDLE_ID, false],
  [SYNARA_BETA_BUNDLE_ID, true],
] as const)(
  "ships Canvas on every flavor and adds canvas context to a linked chat only with Synara Pro (%s, pro %s)",
  async (bundleId, pro) => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
    // A packaged flavor ignores the development opt-in: only Pro unlocks it.
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
    vi.resetModules();
    const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
    expect(isServerBetaFeatureEnabled(DESIGN_CANVAS_BETA_FEATURE)).toBe(true);
    // A chat linked to a work, as an agent's synara_create_canvas leaves it (written with Pro).
    const directory = await mkdtemp(path.join(tmpdir(), "synara-canvas-gate-"));
    directories.push(directory);
    const threadId = ThreadId.makeUnsafe("linked-chat");
    const registry = await import("./proEntitlementRegistry");
    registry.registerProEntitlement(proSource(true));
    const { makeCanvasLibraryStore } = await import("./canvasLibraryStore");
    await makeCanvasLibraryStore(directory).create(
      { id: "work", title: "Work" },
      undefined,
      threadId,
    );
    registry.registerProEntitlement(proSource(pro));
    const { canvasTurnContext } = await import("./canvasTurnContext");
    const context = await canvasTurnContext(directory, threadId);
    if (pro) expect(context).toContain('workId="work"');
    else expect(context).toBe("");
    registry.registerProEntitlement(undefined);
  },
);
