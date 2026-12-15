import { DEVICE_USER_CODE_ALPHABET } from "@synara/contracts";

import type { HostEnrollment } from "./api";

export type DiscoverabilityPromptDecision =
  | { readonly prompt: true }
  | {
      readonly prompt: false;
      readonly reason: "no-host" | "personal-org" | "already-acknowledged" | "unknown-membership";
    };

/** Unknown member count does not prompt: the prompt is the step toward sharing, and the next successful enrollment read asks properly. */
export function shouldPromptForDiscoverability(
  enrollment: HostEnrollment | null | undefined,
): DiscoverabilityPromptDecision {
  if (!enrollment?.host) return { prompt: false, reason: "no-host" };
  if (enrollment.discoverabilityAcknowledged) {
    return { prompt: false, reason: "already-acknowledged" };
  }
  const members = enrollment.organizationMemberCount;
  if (members === null || !Number.isFinite(members)) {
    return { prompt: false, reason: "unknown-membership" };
  }
  if (members <= 1) return { prompt: false, reason: "personal-org" };
  return { prompt: true };
}

export const DEVICE_USER_CODE_LENGTH = 8;

export const DEVICE_USER_CODE_GROUP_SIZE = 4;

const ALPHABET = new Set(DEVICE_USER_CODE_ALPHABET);

export function normalizeUnambiguousCode(raw: string, maxLength: number): string {
  let normalized = "";
  for (const character of raw.toUpperCase()) {
    if (!ALPHABET.has(character)) continue;
    normalized += character;
    if (normalized.length === maxLength) break;
  }
  return normalized;
}

/** I, O, 0 and 1 are dropped because people mistype them; accepting one would burn a rate-limited approval attempt. */
export function normalizeDeviceUserCode(raw: string): string {
  return normalizeUnambiguousCode(raw, DEVICE_USER_CODE_LENGTH);
}

export function formatUnambiguousCode(normalized: string, groupSize: number): string {
  const groups: string[] = [];
  for (let index = 0; index < normalized.length; index += groupSize) {
    groups.push(normalized.slice(index, index + groupSize));
  }
  return groups.join("-");
}

export function formatDeviceUserCode(normalized: string): string {
  return formatUnambiguousCode(normalized, DEVICE_USER_CODE_GROUP_SIZE);
}

export function isCompleteDeviceUserCode(normalized: string): boolean {
  return normalized.length === DEVICE_USER_CODE_LENGTH;
}
