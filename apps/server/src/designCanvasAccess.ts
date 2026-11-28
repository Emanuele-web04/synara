/**
 * designCanvasAccess - the one server-side answer to "does this host serve the design canvas?".
 *
 * Canvas ships in Stable and Beta and unlocks with Synara Pro (proEntitlement.ts). Every
 * gate reads this module: the `canvas.*` RPCs and their event stream, the canvas library
 * store's writes, the agent canvas tools and the per-turn canvas context. Development and
 * non-desktop ("unknown" flavor) hosts, which include the test suites, may opt in with
 * `SYNARA_DESIGN_CANVAS=1`; Stable, Beta and the other packaged flavors ignore it.
 *
 * @module designCanvasAccess
 */
import {
  DESIGN_CANVAS_PRO_REQUIRED_CODE,
  DESIGN_CANVAS_PRO_REQUIRED_MESSAGE,
  type ServerDesignCanvasAccess,
  WsRpcError,
} from "@synara/contracts";
import { desktopFlavorFromBundleId } from "@synara/shared/betaFeatures";
import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

import { currentProEntitlement, onProEntitlementChange } from "./proEntitlementRegistry";

export const DESIGN_CANVAS_OPT_IN_ENV = "SYNARA_DESIGN_CANVAS";

/** Read on every call, so a test can stub the environment without reloading modules. */
export function designCanvasOptIn(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[DESIGN_CANVAS_OPT_IN_ENV] !== "1") return false;
  const flavor = desktopFlavorFromBundleId(env[SYNARA_DESKTOP_BUNDLE_ID_ENV]);
  return flavor === "development" || flavor === "unknown";
}

export function isDesignCanvasEnabled(): boolean {
  return designCanvasOptIn() || currentProEntitlement().pro;
}

export function designCanvasAccess(): ServerDesignCanvasAccess {
  return { access: isDesignCanvasEnabled() ? "granted" : "locked" };
}

export function designCanvasProRequiredError(): WsRpcError {
  return new WsRpcError({
    message: DESIGN_CANVAS_PRO_REQUIRED_MESSAGE,
    code: DESIGN_CANVAS_PRO_REQUIRED_CODE,
    retryable: false,
  });
}

/** Throws the stable refusal unless the canvas is unlocked right now. */
export function requireDesignCanvas(): void {
  if (!isDesignCanvasEnabled()) throw designCanvasProRequiredError();
}

/** Calls `listener` only when access flips between granted and locked. */
export function onDesignCanvasAccessChange(
  listener: (access: ServerDesignCanvasAccess) => void,
): () => void {
  let last = designCanvasAccess().access;
  return onProEntitlementChange(() => {
    const next = designCanvasAccess();
    if (next.access === last) return;
    last = next.access;
    listener(next);
  });
}
