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

export function requireDesignCanvas(): void {
  if (!isDesignCanvasEnabled()) throw designCanvasProRequiredError();
}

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
