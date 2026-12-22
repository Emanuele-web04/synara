import {
  HUB_TASK_KEY_MAX_LENGTH,
  HUB_TASK_KEY_PATTERN,
  hubWorkLogicalTaskKey,
  hubWorkPositionalTaskKey,
  type ProjectId,
} from "@synara/contracts";

import { stableGatewayDigest } from "./creationUtils";

export { hubWorkLogicalTaskKey, hubWorkPositionalTaskKey };

export function normalizeHubTaskKey(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized.length > HUB_TASK_KEY_MAX_LENGTH ||
    !HUB_TASK_KEY_PATTERN.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

export function hubWorkWorkItemId(input: {
  readonly projectId: ProjectId;
  readonly scopeKey: string;
  readonly taskKey: string;
}): string {
  return `hub-work:${stableGatewayDigest(
    { projectId: input.projectId, scopeKey: input.scopeKey, taskKey: input.taskKey },
    40,
  )}`;
}

export function hubWorkTaskFingerprint(input: {
  readonly sourceMessages: readonly unknown[];
  readonly spec: unknown;
  readonly title: string | undefined;
}): string {
  return stableGatewayDigest(
    {
      sourceMessages: input.sourceMessages,
      spec: input.spec,
      title: input.title ?? null,
    },
    64,
  );
}

export function hubWorkRequestFingerprint(input: {
  readonly sourceMessages: readonly unknown[];
  readonly taskKeys: readonly string[];
}): string {
  return stableGatewayDigest(
    { sourceMessages: input.sourceMessages, taskKeys: [...input.taskKeys].toSorted() },
    64,
  );
}
