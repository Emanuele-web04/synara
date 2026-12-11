// FILE: matesErrors.ts
// Purpose: How a SynMate surface tells the user an action failed: the reason with its causes, and
//          an error toast that carries it under the action's own title.
// Layer: SynMate UI helper
// Exports: describeMatesError, toastMatesError

import { describeErrorMessage } from "@synara/shared/errorMessages";

import { toastManager } from "../ui/toast";

/** Why a SynMate action failed, causes included. */
export const describeMatesError = (error: unknown): string =>
  describeErrorMessage(error, String(error));

/** An error toast titled `title`, the reason under it. */
export function toastMatesError(title: string, error: unknown): void {
  toastManager.add({ type: "error", title, description: describeMatesError(error) });
}
