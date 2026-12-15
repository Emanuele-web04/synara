import { readExecutionContext } from "./hosts/executionContext";

import type {
  ComputerPermission,
  ComputerProvisionResult,
  DesktopAppSnapPermissionKind,
  DesktopAppSnapState,
  DesktopBridge,
} from "@synara/contracts";
import {
  COMPUTER_PERMISSION_KINDS,
  missingComputerAppSnapPermissions,
} from "@synara/shared/computerGrants";

import { t } from "~/i18n";
import { localizedComputerPermissions } from "./computerToolPresentation";

import { computerStatusNeedsSetup } from "~/components/ComputerPanel.logic";
import { isLoopbackHostname } from "~/components/Sidebar.logic";

export function readLocalComputerPermissionBridge(): DesktopBridge["appSnap"] | null {
  if (globalThis.window?.nativeApi || readExecutionContext()?.remote) return null;
  const bridge = globalThis.window?.desktopBridge;
  if (!bridge?.appSnap) return null;
  try {
    const endpoint = bridge.getWsUrl?.();
    if (!endpoint) return null;
    const url = new URL(endpoint);
    return (url.protocol === "ws:" || url.protocol === "wss:") && isLoopbackHostname(url.hostname)
      ? bridge.appSnap
      : null;
  } catch {
    return null;
  }
}

export function computerPermissionSetupSupported(state: DesktopAppSnapState | null): boolean {
  return state?.supported === true && state.platform === "macos";
}

/** One fresh, explicit activation check; ordinary sends do not call this. */
export async function prepareComputerPermissionGuide(input: {
  readonly getPermissionState?: (
    permissions: readonly DesktopAppSnapPermissionKind[],
  ) => Promise<DesktopAppSnapState>;
  readonly startPermissionSetup?: (
    permissions: readonly DesktopAppSnapPermissionKind[],
  ) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}): Promise<boolean> {
  if (!input.getPermissionState || !input.startPermissionSetup) return input.isCurrent();
  if (!input.isCurrent()) return false;
  const state = await input.getPermissionState(COMPUTER_PERMISSION_KINDS);
  if (!input.isCurrent()) return false;
  if (!computerPermissionSetupSupported(state)) return true;
  if (missingComputerAppSnapPermissions(state).length === 0) return true;
  await input.startPermissionSetup(COMPUTER_PERMISSION_KINDS);
  return false; // Preserve the draft; granting access never auto-sends the task.
}

export type ComputerProvisionOutcome = "ready" | "incomplete";

export function computerProvisionOutcome(
  result: ComputerProvisionResult,
): ComputerProvisionOutcome {
  return result.status.availability.kind === "available" &&
    result.status.health.status === "connected" &&
    !computerStatusNeedsSetup(result.status)
    ? "ready"
    : "incomplete";
}

export interface ComputerProvisionToast {
  readonly type: "info" | "success" | "warning" | "error";
  readonly title: string;
  readonly description: string;
}

/**
 * Raised as the call starts, because the call's visible effect is a macOS
 * dialog appearing over Synara and the user needs to know Synara asked for it.
 *
 * The grants are named through `listComputerPermissions` rather than written
 * out, so this cannot drift out of the one fixed ordering every other surface
 * uses — a hand-written "Screen Recording and Accessibility" here against
 * "Accessibility and Screen Recording" in the card is exactly the divergence
 * that module exists to prevent.
 */
export function computerProvisionStartToast(
  missing: readonly ComputerPermission[] = [],
): ComputerProvisionToast {
  const labels = localizedComputerPermissions(missing);
  return {
    type: "info",
    title: t("computer:provisionStarting"),
    description:
      labels.length > 0
        ? t("computer:provisionPermissionsPrompt", { permissions: labels })
        : t("computer:provisionSetupDescription"),
  };
}

export function computerProvisionResultToast(
  result: ComputerProvisionResult,
): ComputerProvisionToast {
  return computerProvisionOutcome(result) === "ready"
    ? { type: "success", title: t("computer:computerControlIsReady"), description: result.summary }
    : {
        type: "warning",
        title: t("computer:provisionIncomplete"),
        description: result.summary,
      };
}

export function computerProvisionErrorToast(error: unknown): ComputerProvisionToast {
  return {
    type: "error",
    title: t("computer:provisionFailed"),
    description: provisionErrorMessage(error),
  };
}

export function provisionErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : t("computer:provisionNoReason");
}

export function computerProvisionNote(state: {
  readonly isPending: boolean;
  readonly missing?: readonly ComputerPermission[];
  readonly error?: unknown;
  readonly result?: ComputerProvisionResult | undefined;
}): string | undefined {
  if (state.isPending) {
    if (state.missing?.length) {
      return t("computer:provisionCheckingPermissions", {
        permissions: localizedComputerPermissions(state.missing),
      });
    }
    return t("computer:provisionPending");
  }
  if (state.error !== undefined && state.error !== null) {
    return t("computer:provisionError", { reason: provisionErrorMessage(state.error) });
  }
  return state.result?.summary;
}
