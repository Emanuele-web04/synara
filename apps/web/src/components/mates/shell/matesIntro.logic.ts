import type { MatesStatus } from "../../../mates/matesStore";

export function matesIntroState(input: {
  readonly status: MatesStatus;
  readonly mates: ReadonlyArray<{ readonly kind: string }>;
  readonly seen: boolean;
  readonly editorOpen: boolean;
}): "show" | "acknowledge" | "wait" {
  if (input.seen || input.status !== "ready" || input.mates.length === 0) return "wait";
  if (input.mates.some((mate) => mate.kind !== "main")) return "acknowledge";
  return input.editorOpen ? "wait" : "show";
}
