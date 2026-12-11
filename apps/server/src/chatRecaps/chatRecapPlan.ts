// FILE: chatRecapPlan.ts
// Purpose: Decides what the Inbox does when a chat's turn ends: skip it (and why), write a recap
//          without the model (a failed turn with no reply), or ask the model for one, with the
//          material and state it reads. Pure, so every rule is tested without a database.
// Layer: Server logic (consumed by ChatRecapService)

import {
  MATE_REPORT_MESSAGE_PREFIX,
  type ChatRecapOutcome,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  type TurnId,
} from "@synara/contracts";
import { coordinatorCheckinTurnReport } from "@synara/shared/coordinatorCheckin";

/** Quiet time after a turn ends before its recap is written; a quick follow-up turn replaces it. */
export const CHAT_RECAP_DEBOUNCE_MS = 5_000;
/** A chat driven by automations gets at most one recap in this window. */
export const CHAT_RECAP_AUTOMATION_MIN_INTERVAL_MS = 10 * 60_000;
export const CHAT_RECAP_GENERATION_TIMEOUT_MS = 90_000;
/**
 * Only turns that ended this recently get a recap: a restart that resets every session must not
 * recap every old chat at once.
 */
export const CHAT_RECAP_MAX_TURN_AGE_MS = 15 * 60_000;
/** Newest messages the recap reads: the turn's own plus a little context before it. */
export const CHAT_RECAP_MESSAGE_LIMIT = 8;

const MAX_MESSAGE_CHARS = 600;
const MAX_MATERIAL_CHARS = 4_000;
const MAX_STATE_CHARS = 1_500;
const MAX_CHANGED_FILES = 5;
const MAX_ERROR_CHARS = 200;

export type ChatRecapThread = Pick<
  OrchestrationThreadShell,
  | "id"
  | "projectId"
  | "title"
  | "archivedAt"
  | "latestTurn"
  | "session"
  | "creationSource"
  | "sidechatSourceThreadId"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "hasActionableProposedPlan"
>;

export interface ExistingChatRecap {
  readonly turnId: TurnId | null;
  readonly recap: string;
  readonly atMs: number;
}

export type ChatRecapSkipReason =
  | "missing"
  | "archived"
  | "no-turn"
  | "turn-running"
  | "subagent"
  | "sidechat"
  | "stale"
  | "already-recapped"
  | "no-reply"
  | "silent-checkin"
  | "automation-rate-limit";

interface ChatRecapTurn {
  readonly turnId: TurnId;
  readonly outcome: ChatRecapOutcome;
  readonly needsYou: boolean;
  /** Files the turn's diff touched; null when no diff is known. */
  readonly filesChanged: number | null;
  /** How long the turn ran; null without both its start and its end. */
  readonly durationMs: number | null;
}

export type ChatRecapPlan =
  | { readonly kind: "skip"; readonly reason: ChatRecapSkipReason }
  | (ChatRecapTurn & { readonly kind: "write"; readonly recap: string })
  | (ChatRecapTurn & {
      readonly kind: "generate";
      readonly newMaterial: string;
      readonly currentState: string;
    });

const skip = (reason: ChatRecapSkipReason): ChatRecapPlan => ({ kind: "skip", reason });

function compact(text: string, max: number): string {
  const single = text.replace(/\s+/gu, " ").trim();
  return single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
}

function outcomeOf(
  state: NonNullable<ChatRecapThread["latestTurn"]>["state"],
): ChatRecapOutcome | null {
  switch (state) {
    case "completed":
      return "completed";
    case "error":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "running":
      return null;
  }
}

/**
 * The turn's messages: its own, and the user's messages just before them (a user message is
 * stored without the turn it starts).
 */
function messagesOfTurn(
  messages: readonly OrchestrationMessage[],
  turnId: TurnId,
): OrchestrationMessage[] {
  const first = messages.findIndex((message) => message.turnId === turnId);
  if (first === -1) return [];
  let start = first;
  while (start > 0) {
    const before = messages[start - 1]!;
    if (before.role !== "user" || (before.turnId != null && before.turnId !== turnId)) break;
    start -= 1;
  }
  return messages
    .slice(start)
    .filter((message, index) => index < first - start || message.turnId === turnId);
}

/** The chat waits on the user: an approval, a question, or a plan to approve. */
export function chatRecapNeedsYou(thread: ChatRecapThread): boolean {
  return (
    thread.hasPendingApprovals === true ||
    thread.hasPendingUserInput === true ||
    thread.hasActionableProposedPlan === true
  );
}

/** Whether the turn was started by an automation (a heartbeat, a run, a wake), not by a person. */
function automationDriven(
  thread: ChatRecapThread,
  turnUserMessage: OrchestrationMessage | undefined,
): boolean {
  if (thread.creationSource === "automation_run") return true;
  if (!turnUserMessage || turnUserMessage.dispatchOrigin !== "automation") return false;
  // A Mates delegation report wakes its mate as an automation, but it is the one recap the user
  // asked for: never rate-limited.
  return !turnUserMessage.id.startsWith(MATE_REPORT_MESSAGE_PREFIX);
}

function buildMaterial(thread: ChatRecapThread, messages: readonly OrchestrationMessage[]): string {
  const lines = [`Thread: ${compact(thread.title, 200)}`];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = compact(message.text, MAX_MESSAGE_CHARS);
    const attachments = (message.attachments ?? []).flatMap((attachment) =>
      "name" in attachment ? [attachment.name] : [],
    );
    if (text.length === 0 && attachments.length === 0) continue;
    const suffix = attachments.length > 0 ? ` Attachments: ${attachments.join(", ")}.` : "";
    lines.push(`[${message.role}] ${text}${suffix}`.trim());
  }
  return lines.join("\n").slice(0, MAX_MATERIAL_CHARS);
}

function buildState(
  thread: ChatRecapThread,
  outcome: ChatRecapOutcome,
  changedFiles: readonly string[],
): string {
  // The recap is a message about this one turn (the Inbox sends one per turn), so the model gets
  // no earlier recap to keep and is told what to cover and in which language.
  const lines = [
    "This recap is a message to the user about the turn that just ended: what it did and what is next. Do not retell earlier turns.",
    "Write it in the language the user writes in above.",
    `Latest turn: ${outcome}`,
  ];
  if (thread.hasPendingApprovals) lines.push("Pending: approval required");
  if (thread.hasPendingUserInput) lines.push("Pending: user input required");
  if (thread.hasActionableProposedPlan) lines.push("Pending: actionable proposed plan");
  const lastError = thread.session?.lastError;
  if (outcome === "failed" && lastError) {
    lines.push(`Error: ${compact(lastError, MAX_ERROR_CHARS)}`);
  }
  if (changedFiles.length > 0) {
    lines.push(`Latest changed files: ${changedFiles.slice(0, MAX_CHANGED_FILES).join(", ")}`);
  }
  return lines.join("\n").slice(0, MAX_STATE_CHARS);
}

/**
 * What to do for `thread` now that a turn ended. `messages` are its newest messages, oldest
 * first; `changedFiles` the paths the turn's diff touched, when known (empty otherwise).
 */
export function planChatRecap(input: {
  readonly thread: ChatRecapThread | undefined;
  readonly messages: readonly OrchestrationMessage[];
  readonly existing: ExistingChatRecap | null;
  readonly changedFiles: readonly string[];
  readonly nowMs: number;
}): ChatRecapPlan {
  const { thread, existing } = input;
  if (!thread) return skip("missing");
  if (thread.archivedAt) return skip("archived");
  // A provider's own subagent is part of its parent's turn; a sidechat is a side question.
  if (thread.creationSource === "provider_native") return skip("subagent");
  if (thread.sidechatSourceThreadId) return skip("sidechat");
  const turn = thread.latestTurn;
  if (!turn) return skip("no-turn");
  const outcome = outcomeOf(turn.state);
  const session = thread.session;
  const busy =
    session !== null &&
    session.activeTurnId !== null &&
    session.status !== "error" &&
    session.activeTurnId !== turn.turnId;
  if (outcome === null || busy || (session !== null && session.status === "starting")) {
    return skip("turn-running");
  }
  if (existing?.turnId === turn.turnId) return skip("already-recapped");
  const endedAtMs = Date.parse(turn.completedAt ?? turn.startedAt ?? turn.requestedAt) || 0;
  if (input.nowMs - endedAtMs > CHAT_RECAP_MAX_TURN_AGE_MS) return skip("stale");

  const turnMessages = messagesOfTurn(input.messages, turn.turnId);
  const turnUserMessage = turnMessages.find((message) => message.role === "user");
  const reply = turnMessages
    .filter((message) => message.role === "assistant" && message.text.trim().length > 0)
    .at(-1);

  const checkin = coordinatorCheckinTurnReport({
    messages: input.messages,
    turnId: turn.turnId,
  });
  if (checkin?.silent && outcome === "completed") return skip("silent-checkin");

  if (
    existing !== null &&
    automationDriven(thread, turnUserMessage) &&
    input.nowMs - existing.atMs < CHAT_RECAP_AUTOMATION_MIN_INTERVAL_MS
  ) {
    return skip("automation-rate-limit");
  }

  const needsYou = chatRecapNeedsYou(thread);
  const startedAtMs = turn.startedAt ? Date.parse(turn.startedAt) : Number.NaN;
  const completedAtMs = turn.completedAt ? Date.parse(turn.completedAt) : Number.NaN;
  const facts = {
    filesChanged: input.changedFiles.length > 0 ? new Set(input.changedFiles).size : null,
    durationMs:
      Number.isFinite(startedAtMs) && Number.isFinite(completedAtMs)
        ? Math.max(0, completedAtMs - startedAtMs)
        : null,
  };
  if (!reply) {
    // A failed turn says why without the model; anything else with no reply has nothing to tell.
    if (outcome !== "failed") return skip("no-reply");
    const reason = session?.lastError ? compact(session.lastError, MAX_ERROR_CHARS) : null;
    return {
      kind: "write",
      turnId: turn.turnId,
      outcome,
      needsYou,
      ...facts,
      recap: reason ? `The turn failed: ${reason}` : "The turn failed before replying.",
    };
  }

  return {
    kind: "generate",
    turnId: turn.turnId,
    outcome,
    needsYou,
    ...facts,
    newMaterial: buildMaterial(thread, turnMessages),
    currentState: buildState(thread, outcome, input.changedFiles),
  };
}

/** Whether the turn the plan covered is still the chat's latest, finished one. */
export function chatRecapStillCurrent(
  thread: ChatRecapThread | undefined,
  turnId: TurnId,
): boolean {
  const turn = thread?.latestTurn;
  return turn !== null && turn !== undefined && turn.turnId === turnId && turn.state !== "running";
}
