import { describeErrorMessage } from "@synara/shared/errorMessages";

import { toastManager } from "../ui/toast";

export const describeMatesError = (error: unknown): string =>
  describeErrorMessage(error, String(error));

export function toastMatesError(title: string, error: unknown): void {
  toastManager.add({ type: "error", title, description: describeMatesError(error) });
}
