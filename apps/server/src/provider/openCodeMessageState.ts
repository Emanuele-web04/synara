import { createHash } from "node:crypto";

import type { Part } from "@opencode-ai/sdk/v2";

export function openCodeSnapshotKey(value: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? String(value);
  } catch {
    serialized = String(value);
  }
  return createHash("sha256").update(serialized).digest("hex");
}

type OpenCodeTextualPart = Extract<Part, { type: "text" | "reasoning" }>;

export type RetainedOpenCodePart =
  | OpenCodeTextualPart
  | (Pick<Part, "id" | "sessionID" | "messageID"> & {
      readonly type: Exclude<Part["type"], OpenCodeTextualPart["type"]>;
    });

export function retainedOpenCodePart(part: RetainedOpenCodePart): RetainedOpenCodePart {
  if (part.type === "text" || part.type === "reasoning") return part;
  const { id, sessionID, messageID, type } = part;
  return { id, sessionID, messageID, type };
}

export class OpenCodePartIndex<Part extends { readonly messageID: string }> extends Map<
  string,
  Part
> {
  private readonly partIdsByMessageId = new Map<string, Set<string>>();

  override set(partId: string, part: Part): this {
    const previous = super.get(partId);
    if (previous !== undefined && previous.messageID !== part.messageID) {
      this.unindex(partId, previous.messageID);
    }
    super.set(partId, part);
    let partIds = this.partIdsByMessageId.get(part.messageID);
    if (partIds === undefined) {
      partIds = new Set();
      this.partIdsByMessageId.set(part.messageID, partIds);
    }
    partIds.add(partId);
    return this;
  }

  override delete(partId: string): boolean {
    const previous = super.get(partId);
    if (previous !== undefined) {
      this.unindex(partId, previous.messageID);
    }
    return super.delete(partId);
  }

  override clear(): void {
    super.clear();
    this.partIdsByMessageId.clear();
  }

  entriesForMessage(messageId: string): Array<[string, Part]> {
    const partIds = this.partIdsByMessageId.get(messageId);
    if (partIds === undefined) {
      return [];
    }
    const entries: Array<[string, Part]> = [];
    for (const partId of partIds) {
      const part = super.get(partId);
      if (part !== undefined) {
        entries.push([partId, part]);
      }
    }
    return entries;
  }

  partsForMessage(messageId: string): Part[] {
    return this.entriesForMessage(messageId).map(([, part]) => part);
  }

  private unindex(partId: string, messageId: string): void {
    const partIds = this.partIdsByMessageId.get(messageId);
    if (partIds === undefined) {
      return;
    }
    partIds.delete(partId);
    if (partIds.size === 0) {
      this.partIdsByMessageId.delete(messageId);
    }
  }
}

export interface OpenCodeMessageState<Part extends { readonly messageID: string }> {
  readonly messageRoleById: Map<string, "user" | "assistant">;
  readonly messageSnapshotKeyById: Map<string, string>;
  readonly partById: OpenCodePartIndex<Part>;
  readonly partSnapshotKeyById: Map<string, string>;
  readonly emittedTextByPartId: Map<string, string>;
  readonly completedAssistantPartIds: Set<string>;
  readonly pendingTextDeltasByPartId: Map<
    string,
    {
      readonly messageId: string;
      readonly text: string;
      readonly bufferedAfterKnownSnapshot: boolean;
      readonly baseText?: string;
    }
  >;
}

export function forgetOpenCodePart<Part extends { readonly messageID: string }>(
  state: OpenCodeMessageState<Part>,
  partId: string,
): void {
  state.partById.delete(partId);
  state.partSnapshotKeyById.delete(partId);
  state.emittedTextByPartId.delete(partId);
  state.completedAssistantPartIds.delete(partId);
  state.pendingTextDeltasByPartId.delete(partId);
}

export function forgetOpenCodeMessage<Part extends { readonly messageID: string }>(
  state: OpenCodeMessageState<Part>,
  messageId: string,
): void {
  state.messageRoleById.delete(messageId);
  state.messageSnapshotKeyById.delete(messageId);
  for (const [partId] of state.partById.entriesForMessage(messageId)) {
    forgetOpenCodePart(state, partId);
  }
  for (const [partId, pending] of state.pendingTextDeltasByPartId) {
    if (pending.messageId === messageId) forgetOpenCodePart(state, partId);
  }
}
