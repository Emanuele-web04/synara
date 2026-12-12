import { summarizeComputerAuditArgs } from "../computer/computerAuditLog.ts";
import { isSensitiveKey } from "../sensitiveKeys.ts";

const PRIVATE_INPUTS = new Set(["text", "value", "prompt_text", "headers", "environment"]);

/** Show an action's shape on a durable approval card without persisting input payloads. */
export function computerApprovalDisplayArgs(args: Record<string, unknown>): string {
  const summary = summarizeComputerAuditArgs(args);
  return JSON.stringify(summary, (key, value: unknown) =>
    PRIVATE_INPUTS.has(key.toLowerCase()) || isSensitiveKey(key) ? undefined : value,
  );
}
