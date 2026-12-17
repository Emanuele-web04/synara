import { readExecutionContext } from "./lib/hosts/executionContext";

export type ComposerComputerControlMode = "off" | "request" | "chat";
export function resolveComputerControlMode(
  mode: ComposerComputerControlMode | undefined,
  legacyEnabled?: boolean,
): ComposerComputerControlMode {
  return mode ?? (legacyEnabled === true ? "chat" : "off");
}

/** A remote host refuses computer control, so applying the machine-wide default there would reject every send. */
export function resolveComputerControlDefault(settingEnabled: boolean): boolean {
  return settingEnabled && !readExecutionContext()?.remote;
}
