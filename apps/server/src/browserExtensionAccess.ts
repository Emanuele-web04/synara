/**
 * browserExtensionAccess - the one server-side answer to "may this host drive the
 * person's own browser?".
 *
 * Synara Browser ships in the supported desktop flavors and is part of Synara Pro. The gate lives
 * here, on the host, and every extension tool reads it on each `tools/list` and
 * `tools/call` — never in the extension, which cannot be trusted to police a
 * commercial boundary and must keep working for a paid account after an update.
 * Development hosts and the test suites may opt in with `SYNARA_BROWSER_EXTENSION=1`.
 *
 * @module browserExtensionAccess
 */
import { desktopFlavorFromBundleId } from "@synara/shared/betaFeatures";
import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

import { GatewayToolError } from "./agentGateway/toolRuntime.ts";
import { currentProEntitlement } from "./proEntitlementRegistry";

export const BROWSER_EXTENSION_OPT_IN_ENV = "SYNARA_BROWSER_EXTENSION";
export const BROWSER_EXTENSION_PRO_REQUIRED_CODE = "browser_extension_pro_required";
export const BROWSER_EXTENSION_PRO_REQUIRED_MESSAGE =
  "Synara Browser is part of Synara Pro. Upgrade in Settings › Usage › Billing to let agents use your own Chrome.";

/** Read on every call, so a test can stub the environment without reloading modules. */
export function browserExtensionOptIn(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[BROWSER_EXTENSION_OPT_IN_ENV] !== "1") return false;
  const flavor = desktopFlavorFromBundleId(env[SYNARA_DESKTOP_BUNDLE_ID_ENV]);
  return flavor === "development" || flavor === "unknown";
}

export function isBrowserExtensionEnabled(): boolean {
  return browserExtensionOptIn() || currentProEntitlement().pro;
}

/**
 * The refusal a tool carries while the host lacks the entitlement, or null when
 * it may run. Building the error here (not at the call site) keeps `tools/list`
 * and `tools/call` answering the same thing.
 */
export function browserExtensionRefusal(): GatewayToolError | null {
  return isBrowserExtensionEnabled()
    ? null
    : new GatewayToolError(
        BROWSER_EXTENSION_PRO_REQUIRED_CODE,
        BROWSER_EXTENSION_PRO_REQUIRED_MESSAGE,
      );
}
