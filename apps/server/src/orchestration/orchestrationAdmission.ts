import type { OrchestrationCommand } from "@synara/contracts";

export const ORCHESTRATION_COMMAND_QUEUE_CAPACITY = 256;
export const ORCHESTRATION_COMMAND_CONTROL_RESERVE = 32;
export const ORCHESTRATION_EVENT_PUBSUB_CAPACITY = 1_024;

export type OrchestrationCommandAdmissionDecision =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: "overloaded" | "stopped" };

export type OrchestrationCommandLane = "control" | "user" | "normal";

/** Membership means settling in-flight work; a command that starts new work here would spawn a turn that shutdown orphans. */
export function usesReservedCommandAdmission(type: OrchestrationCommand["type"]): boolean {
  switch (type) {
    case "thread.turn.interrupt":
    case "thread.task.stop":
    case "thread.task.background":
    case "thread.approval.respond":
    case "thread.user-input.respond":
    case "thread.session.stop":
    case "thread.turn.dispatch-queued":
    case "thread.session.set":
    case "thread.message.assistant.complete":
    case "thread.turn.diff.complete":
    case "thread.revert.complete":
    case "thread.conversation.rollback.complete":
      return true;
    default:
      return false;
  }
}

export function isQuiescingCommandAdmissible(type: OrchestrationCommand["type"]): boolean {
  // Journal ingestion is ordered, so rejecting a final output chunk blocks the terminal event; keep it in the normal lane.
  return (
    usesReservedCommandAdmission(type) ||
    type === "thread.activity.append" ||
    type === "thread.message.assistant.delta" ||
    type === "thread.messages.import" ||
    type === "thread.proposed-plan.upsert"
  );
}

export function orchestrationCommandLane(
  type: OrchestrationCommand["type"],
): OrchestrationCommandLane {
  if (usesReservedCommandAdmission(type)) {
    return "control";
  }
  switch (type) {
    // Own lane, not control, so ready turn starts on other keys do not outrank a ready stop.
    case "thread.create":
    case "thread.turn.start":
    case "thread.turn.resume":
    case "thread.checkpoint.revert":
    case "thread.conversation.rollback":
    case "thread.message.edit-and-resend":
      return "user";
    default:
      return "normal";
  }
}
