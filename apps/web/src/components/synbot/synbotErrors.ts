// FILE: synbotErrors.ts
// Purpose: How a SynBot surface tells the user an action failed: the reason with its causes, and
//          an error toast that carries it under the action's own title.
// Layer: SynBot UI helper
// Exports: describeSynbotError, toastSynbotError

import { describeErrorMessage } from "@synara/shared/errorMessages";

import { toastManager } from "../ui/toast";

/** Why a SynBot action failed, causes included. */
export const describeSynbotError = (error: unknown): string =>
  describeErrorMessage(error, String(error));

/** An error toast titled `title`, the reason under it. */
export function toastSynbotError(title: string, error: unknown): void {
  toastManager.add({ type: "error", title, description: describeSynbotError(error) });
}
