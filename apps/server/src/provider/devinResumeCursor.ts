import { DevinAgentType } from "@synara/contracts";
import { Schema } from "effect";

export const DEVIN_RESUME_VERSION = 1 as const;
export const isDevinAgentType = Schema.is(DevinAgentType);

export function parseDevinResumeCursor(
  cursor: unknown,
):
  | { readonly sessionId: string; readonly model?: string; readonly agentType?: DevinAgentType }
  | undefined {
  if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor)) return undefined;
  const { schemaVersion, sessionId, model, agentType } = cursor as Record<string, unknown>;
  if (schemaVersion !== DEVIN_RESUME_VERSION || typeof sessionId !== "string") return undefined;
  const id = sessionId.trim();
  if (!id) return undefined;
  const modelUid = typeof model === "string" ? model.trim() : "";
  return {
    sessionId: id,
    ...(modelUid ? { model: modelUid } : {}),
    ...(isDevinAgentType(agentType) ? { agentType } : {}),
  };
}
