import type {
  ComputerAvailability,
  ComputerBuildSignature,
  ComputerPermission,
} from "@synara/contracts";
import { computerGrantsBlockControl, listComputerPermissions } from "@synara/shared/computerGrants";
import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

import { ComputerBackendError } from "./ComputerBackend.ts";

export function responsibleDesktopBundleId(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const value = env[SYNARA_DESKTOP_BUNDLE_ID_ENV]?.trim();
  return value ? value : undefined;
}

export interface ComputerSetupSignal {
  readonly missing: readonly ComputerPermission[];
  readonly blocking: boolean;
  readonly buildSignature?: ComputerBuildSignature;
  readonly bundleId?: string;
}

export function computerFailureNeedsSetup(error: unknown): boolean {
  if (error instanceof ComputerBackendError) return error.setupRequired;
  const cause: unknown = (error as { readonly cause?: unknown } | null)?.cause;
  return cause instanceof ComputerBackendError && cause.setupRequired;
}

export function computerSetupSignal(input: {
  readonly error?: unknown;
  readonly availability?: ComputerAvailability | undefined;
  readonly missing?: readonly ComputerPermission[] | undefined;
  readonly buildSignature?: ComputerBuildSignature | undefined;
  readonly bundleId?: string | undefined;
}): ComputerSetupSignal | undefined {
  const resolvedBundleId = input.bundleId?.trim() || responsibleDesktopBundleId();
  const app = resolvedBundleId === undefined ? {} : { bundleId: resolvedBundleId };
  if (input.availability?.kind === "permission-required") {
    return {
      missing: input.availability.missing,
      blocking: true,
      buildSignature: input.availability.buildSignature,
      ...app,
    };
  }
  const signature =
    input.buildSignature === undefined ? {} : { buildSignature: input.buildSignature };
  const missing = input.missing ?? [];
  if (input.error !== undefined && computerFailureNeedsSetup(input.error)) {
    return { missing, blocking: true, ...signature, ...app };
  }
  return missing.length > 0
    ? { missing, blocking: computerGrantsBlockControl(missing), ...signature, ...app }
    : undefined;
}

export function computerSetupToolNote(signal: ComputerSetupSignal): string {
  const labels = listComputerPermissions(signal.missing);
  const needed = labels.length > 0 ? labels : "a macOS privacy permission";
  const asked = `Synara needs ${needed} and has shown the user a setup card with a guided flow.`;
  if (signal.blocking) {
    return (
      `${asked} Nothing on the desktop can be driven without it. ` +
      "Stop desktop automation, say in one sentence that you are waiting for the user to grant it, " +
      "and do not retry or work around it until the user says it is granted."
    );
  }
  return (
    `${asked} This one does not block desktop control — only the pictures: screenshots and the ` +
    "computer pane will fail while it is missing, and the window list, the accessibility state " +
    "and every input still work. Do not stop. Carry on with those, say once that you cannot see " +
    "the screen until the user grants it, and target controls by label rather than by coordinates."
  );
}
