// FILE: composerPrediction.ts
// Purpose: The pure decisions behind composer predictions: which turn may be predicted,
//          which conversation text the model reads, and which provider instance, model,
//          and effort generate it.
// Layer: Server domain logic (no IO)
// Exports: resolveComposerPredictionTurnBlocker, isComposerPredictionTurnCurrent,
//          buildComposerPredictionConversation,
//          resolveComposerPredictionRouting, lowestSupportedEffort,
//          resolveComposerPredictionHedgeDelayMs

import {
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  type GitTextGenerationProvider,
  type MessageId,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  type ProviderKind,
  type ServerSettings,
  type TurnId,
} from "@synara/contracts";
import { getModelCapabilities } from "@synara/shared/model";
import {
  providerStartOptionsFromInstance,
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";

import {
  COMPOSER_PREDICTION_CONTEXT_BUDGET,
  isStandaloneGreeting,
} from "../git/textGenerationShared.ts";
import {
  hasDedicatedTextGenerationProvider,
  resolveTextGenerationInputForSelection,
  type TextGenerationProviderInput,
} from "../git/textGenerationSelection.ts";

type ComposerPredictionThread = Pick<
  OrchestrationThreadShell,
  "archivedAt" | "latestTurn" | "session" | "hasPendingApprovals" | "hasPendingUserInput"
>;

/** Why a turn cannot be predicted right now; a content-free code for logs. */
export type ComposerPredictionTurnBlocker =
  | "thread-missing"
  | "thread-archived"
  | "turn-not-latest"
  | "turn-incomplete"
  | "session-busy"
  | "pending-approval"
  | "pending-user-input";

/**
 * Null while `expectedTurnId` is still the thread's latest turn, that turn completed with a
 * final assistant reply, and nothing is running or waiting on the user; otherwise the first
 * reason it is not. Checked before and again after generation.
 */
export function resolveComposerPredictionTurnBlocker(
  thread: ComposerPredictionThread | undefined,
  expectedTurnId: TurnId,
): ComposerPredictionTurnBlocker | null {
  if (!thread) return "thread-missing";
  if (thread.archivedAt != null) return "thread-archived";
  const turn = thread.latestTurn;
  if (!turn || turn.turnId !== expectedTurnId) return "turn-not-latest";
  if (turn.state !== "completed" || turn.completedAt === null || turn.assistantMessageId === null) {
    return "turn-incomplete";
  }
  const sessionStatus = thread.session?.status;
  if (sessionStatus === "running" || sessionStatus === "starting") return "session-busy";
  if (thread.hasPendingApprovals === true) return "pending-approval";
  if (thread.hasPendingUserInput === true) return "pending-user-input";
  return null;
}

/** True when {@link resolveComposerPredictionTurnBlocker} finds nothing in the way. */
export function isComposerPredictionTurnCurrent(
  thread: ComposerPredictionThread | undefined,
  expectedTurnId: TurnId,
): boolean {
  return resolveComposerPredictionTurnBlocker(thread, expectedTurnId) === null;
}

type ComposerPredictionMessage = Pick<
  OrchestrationMessage,
  "id" | "role" | "text" | "streaming" | "attachments" | "turnId"
>;

interface ComposerPredictionExchange {
  readonly requests: string[];
  reply: string | null;
  replyTurnId?: TurnId | null;
}

const OMITTED_MARKER = "[...]";
const USER_LABEL = "User: ";
const ASSISTANT_LABEL = "Assistant: ";
const MESSAGE_SEPARATOR = "\n\n";
const TRIVIAL_GREETING_MAX_REPLY_CHARS = 200;

function isTrivialGreetingOnlyExchange(
  exchanges: ReadonlyArray<ComposerPredictionExchange>,
): boolean {
  if (exchanges.length !== 1) return false;
  const only = exchanges[0];
  if (!only || only.requests.length !== 1 || only.reply === null) return false;
  return (
    isStandaloneGreeting(only.requests[0] ?? "") &&
    only.reply.length < TRIVIAL_GREETING_MAX_REPLY_CHARS &&
    !only.reply.includes("```")
  );
}

function keepTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const tailLength = Math.max(0, maxChars - OMITTED_MARKER.length - 1);
  return `${OMITTED_MARKER}\n${text.slice(text.length - tailLength)}`;
}

function keepHeadAndTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const available = Math.max(0, maxChars - OMITTED_MARKER.length - 2);
  const headLength = Math.ceil(available / 2);
  const tailLength = available - headLength;
  return `${text.slice(0, headLength)}\n${OMITTED_MARKER}\n${text.slice(text.length - tailLength)}`;
}

function joinedLength(lines: ReadonlyArray<string>): number {
  return lines.reduce(
    (total, line, index) => total + line.length + (index > 0 ? MESSAGE_SEPARATOR.length : 0),
    0,
  );
}

/**
 * The transcript a prediction reads: visible user and assistant text only (no
 * tool output, attachments, or activities) from the newest exchanges, oldest
 * first. The latest request and the final reply always come first in the
 * budget; older exchanges are dropped whole, and an oversized final reply keeps
 * its end. Returns null when the final reply is missing, empty, or streaming, or
 * when the user already wrote after it.
 */
export function buildComposerPredictionConversation(input: {
  readonly messages: ReadonlyArray<ComposerPredictionMessage>;
  readonly finalReplyMessageId: MessageId;
}): string | null {
  const budget = COMPOSER_PREDICTION_CONTEXT_BUDGET;
  const finalIndex = input.messages.findIndex(
    (message) => message.id === input.finalReplyMessageId,
  );
  const finalReply = finalIndex >= 0 ? input.messages[finalIndex] : undefined;
  if (
    !finalReply ||
    finalReply.role !== "assistant" ||
    finalReply.streaming ||
    finalReply.text.trim().length === 0
  ) {
    return null;
  }
  if (input.messages.slice(finalIndex + 1).some((message) => message.role === "user")) {
    return null;
  }

  const messagesThroughReply = input.messages.slice(0, finalIndex + 1);
  const exchanges: ComposerPredictionExchange[] = [];
  for (const message of messagesThroughReply) {
    const text = message.text.trim();
    if (message.streaming || text.length === 0) continue;
    const current = exchanges.at(-1);
    if (message.role === "user") {
      if (current && current.reply === null) current.requests.push(text);
      else exchanges.push({ requests: [text], reply: null });
    } else if (message.role === "assistant" && current) {
      // The last assistant message of a turn is the reply that closed it. A message
      // from a later turn without a request (a background-task update) stands alone
      // instead of replacing that reply. Without turn ids, keep the last message.
      const sameTurn =
        current.reply === null ||
        current.replyTurnId == null ||
        message.turnId == null ||
        message.turnId === current.replyTurnId;
      if (sameTurn) {
        current.reply = text;
        current.replyTurnId = message.turnId;
      } else {
        exchanges.push({ requests: [], reply: text, replyTurnId: message.turnId });
      }
    }
  }
  const latest = exchanges.at(-1);
  if (!latest || latest.reply === null) return null;
  // An attachment can make a short greeting a substantive request. Keep
  // its follow-up eligible without adding attachment metadata to the prompt.
  if (
    isTrivialGreetingOnlyExchange(exchanges) &&
    !messagesThroughReply.some((message) => message.attachments?.length)
  ) {
    return null;
  }

  // A background update does not replace the latest user request in the budget.
  const requestedIndex = exchanges.findLastIndex((exchange) => exchange.requests.length > 0);
  const requested = exchanges[requestedIndex]!;
  // The latest request (newest message first) gets its own share of the budget.
  const requestLines: string[] = [];
  for (const request of requested.requests.toReversed()) {
    const line =
      requestLines.length === 0
        ? `${USER_LABEL}${keepHeadAndTail(request, budget.maxLatestRequestChars - USER_LABEL.length)}`
        : `${USER_LABEL}${request}`;
    if (joinedLength([line, ...requestLines]) > budget.maxLatestRequestChars) break;
    requestLines.unshift(line);
  }
  const replyBudget =
    budget.maxChars -
    joinedLength(requestLines) -
    MESSAGE_SEPARATOR.length -
    ASSISTANT_LABEL.length;
  const requestBlock = [...requestLines];
  let finalStatus: string[] = [];
  if (requested === latest) {
    requestBlock.push(`${ASSISTANT_LABEL}${keepTail(latest.reply, replyBudget)}`);
  } else {
    const reply = requested.reply ?? "";
    const sharedBudget = replyBudget - MESSAGE_SEPARATOR.length - ASSISTANT_LABEL.length;
    const statusBudget = Math.min(
      latest.reply.length,
      Math.max(Math.floor(sharedBudget / 2), sharedBudget - reply.length),
    );
    requestBlock.push(`${ASSISTANT_LABEL}${keepTail(reply, sharedBudget - statusBudget)}`);
    finalStatus = [`${ASSISTANT_LABEL}${keepTail(latest.reply, statusBudget)}`];
  }

  // Other exchanges fill what is left, newest first, and only whole.
  const earlierBlocks: string[][] = [];
  const interimBlocks: string[][] = [];
  let used = joinedLength([...requestBlock, ...finalStatus]);
  let exchangeCount = finalStatus.length + 1;
  for (
    let index = exchanges.length - 2;
    index >= 0 && exchangeCount < budget.maxExchanges;
    index--
  ) {
    if (index === requestedIndex) continue;
    const exchange = exchanges[index]!;
    const lines = [
      ...exchange.requests.map((request) => `${USER_LABEL}${request}`),
      ...(exchange.reply === null ? [] : [`${ASSISTANT_LABEL}${exchange.reply}`]),
    ];
    const nextUsed = used + joinedLength(lines) + MESSAGE_SEPARATOR.length;
    if (nextUsed > budget.maxChars) break;
    const blocks = index > requestedIndex ? interimBlocks : earlierBlocks;
    blocks.unshift(lines);
    used = nextUsed;
    exchangeCount++;
  }
  return [...earlierBlocks.flat(), ...requestBlock, ...interimBlocks.flat(), ...finalStatus].join(
    MESSAGE_SEPARATOR,
  );
}

/** Option key each dedicated text-generation provider reads its effort from. */
const EFFORT_OPTION_KEY: Readonly<Record<GitTextGenerationProvider, string>> = {
  claudeAgent: "effort",
  codex: "reasoningEffort",
  cursor: "reasoningEffort",
  droid: "reasoningEffort",
  opencode: "variant",
};

/** Ladder order across providers; a level outside it ranks after every known one. */
const EFFORT_ORDER = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/**
 * The least effort the model's capability data lists, ignoring prompt-prefix and
 * provider-setting modes. Null when the catalog lists no effort for the model.
 */
export function lowestSupportedEffort(provider: ProviderKind, model: string): string | null {
  const capabilities = getModelCapabilities(provider, model);
  const levels = (
    provider === "opencode"
      ? (capabilities.variantOptions ?? [])
      : capabilities.reasoningEffortLevels.filter(
          (level) => level.controlSource === undefined || level.controlSource === "api-effort",
        )
  ).map((level, index) => {
    const rank = EFFORT_ORDER.indexOf(level.value);
    return { value: level.value, rank: rank >= 0 ? rank : EFFORT_ORDER.length + index };
  });
  if (levels.length === 0) return null;
  return levels.reduce((lowest, level) => (level.rank < lowest.rank ? level : lowest)).value;
}

function withLowestEffort(selection: ModelSelection, provider: GitTextGenerationProvider) {
  const lowest = lowestSupportedEffort(provider, selection.model);
  // Without catalog data the chat keeps its own effort rather than an invented one.
  if (lowest === null) return selection;
  const key = EFFORT_OPTION_KEY[provider];
  const options: unknown = selection.options;
  // Options travel either as a record or as a list of `{ id, value }` selections.
  if (Array.isArray(options)) {
    return {
      ...selection,
      options: [
        ...options.filter((option: { readonly id?: unknown }) => option?.id !== key),
        { id: key, value: lowest },
      ],
    } as ModelSelection;
  }
  return {
    ...selection,
    options: { ...(options as Record<string, unknown> | undefined), [key]: lowest },
  } as ModelSelection;
}

/** Earliest a second attempt may start, once a route has shown how fast it usually is. */
export const COMPOSER_PREDICTION_MIN_HEDGE_DELAY_MS = 6_000;
/** Second-attempt delay for a route that has not completed a generation yet. */
export const COMPOSER_PREDICTION_DEFAULT_HEDGE_DELAY_MS = 10_000;

/**
 * When a still-running generation should be raced by a second attempt: after twice the
 * route's usual time (never sooner than the minimum), or after the default when the route
 * has no history. Null when a second attempt could not finish inside the timeout anyway,
 * which is the case for a route that is slow by nature.
 */
export function resolveComposerPredictionHedgeDelayMs(input: {
  readonly recentDurationsMs: ReadonlyArray<number>;
  readonly timeoutMs: number;
}): number | null {
  if (input.recentDurationsMs.length === 0) return COMPOSER_PREDICTION_DEFAULT_HEDGE_DELAY_MS;
  const sorted = input.recentDurationsMs.toSorted((left, right) => left - right);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const delayMs = Math.max(COMPOSER_PREDICTION_MIN_HEDGE_DELAY_MS, median * 2);
  return delayMs + median <= input.timeoutMs ? delayMs : null;
}

export type ComposerPredictionRouting = TextGenerationProviderInput & {
  readonly source: "git-writing-model" | "prediction-model" | "chat-model";
};

/**
 * Smaller model a provider predicts with when the Git-writing model belongs to
 * another instance, so a chat on a frontier model does not pay frontier rates for
 * a one-line guess after every turn. Providers without an entry keep the chat's model.
 */
const COMPOSER_PREDICTION_MODEL: Partial<Record<GitTextGenerationProvider, string>> = {
  claudeAgent: "claude-sonnet-5-5",
  codex: DEFAULT_GIT_TEXT_GENERATION_MODEL,
};

/**
 * Routes a prediction to the chat's own provider instance (its account). The
 * configured Git-writing model is used only when it resolves to that same
 * instance; otherwise the provider's smaller prediction model, or the chat's
 * model when the provider has none. Each runs at its lowest catalog effort. Null
 * when the instance is missing or disabled, its driver has no dedicated text
 * generation, or the session and the thread disagree about the instance.
 */
export function resolveComposerPredictionRouting(input: {
  readonly thread: Pick<OrchestrationThreadShell, "modelSelection" | "session">;
  readonly settings: ServerSettings;
}): ComposerPredictionRouting | null {
  const chatSelection = input.thread.modelSelection;
  const chatInstanceId = resolveModelSelectionInstanceId(chatSelection);
  const sessionInstanceId = input.thread.session?.providerInstanceId;
  if (sessionInstanceId !== undefined && sessionInstanceId !== chatInstanceId) return null;

  const instance = resolveProviderInstance(input.settings, { instanceId: chatInstanceId });
  if (!instance || !instance.enabled) return null;
  const driver = instance.driver;
  if (!hasDedicatedTextGenerationProvider(driver) || driver !== chatSelection.provider) return null;

  const configured = input.settings.textGenerationModelSelection;
  const useConfigured =
    configured.provider === driver &&
    resolveModelSelectionInstanceId(configured) === instance.instanceId;
  const predictionModel = COMPOSER_PREDICTION_MODEL[driver];
  const source: ComposerPredictionRouting["source"] = useConfigured
    ? "git-writing-model"
    : predictionModel
      ? "prediction-model"
      : "chat-model";
  // The prediction model drops the chat's options: they belong to another model, and
  // one such as fast mode would bill a premium for a throwaway suggestion.
  const base =
    source === "git-writing-model"
      ? configured
      : source === "prediction-model"
        ? ({ provider: driver, model: predictionModel } as ModelSelection)
        : chatSelection;
  // Lowest effort on every path: a short prediction gains nothing from reasoning, and a
  // Git-writing selection without an effort would otherwise run at the Git-writing default.
  const selection = withLowestEffort(base, driver);
  // Only the instance's own options: global defaults could name another account.
  const routed = resolveTextGenerationInputForSelection(
    { ...selection, provider: driver, instanceId: instance.instanceId } as ModelSelection,
    providerStartOptionsFromInstance(instance),
  );
  return routed ? { ...routed, source } : null;
}
