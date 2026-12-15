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

export type ComposerPredictionTurnBlocker =
  | "thread-missing"
  | "thread-archived"
  | "turn-not-latest"
  | "turn-incomplete"
  | "session-busy"
  | "pending-approval"
  | "pending-user-input";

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
  if (
    isTrivialGreetingOnlyExchange(exchanges) &&
    !messagesThroughReply.some((message) => message.attachments?.length)
  ) {
    return null;
  }

  const requestedIndex = exchanges.findLastIndex((exchange) => exchange.requests.length > 0);
  const requested = exchanges[requestedIndex]!;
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

const EFFORT_OPTION_KEY: Readonly<Record<GitTextGenerationProvider, string>> = {
  claudeAgent: "effort",
  codex: "reasoningEffort",
  cursor: "reasoningEffort",
  droid: "reasoningEffort",
  opencode: "variant",
};

const EFFORT_ORDER = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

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
  if (lowest === null) return selection;
  const key = EFFORT_OPTION_KEY[provider];
  const options: unknown = selection.options;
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

export const COMPOSER_PREDICTION_MIN_HEDGE_DELAY_MS = 6_000;
export const COMPOSER_PREDICTION_DEFAULT_HEDGE_DELAY_MS = 10_000;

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

const COMPOSER_PREDICTION_MODEL: Partial<Record<GitTextGenerationProvider, string>> = {
  claudeAgent: "claude-sonnet-5-5",
  codex: DEFAULT_GIT_TEXT_GENERATION_MODEL,
};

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
  // The prediction model drops the chat's options: they belong to another model, and one such as fast mode would bill a premium.
  const base =
    source === "git-writing-model"
      ? configured
      : source === "prediction-model"
        ? ({ provider: driver, model: predictionModel } as ModelSelection)
        : chatSelection;
  const selection = withLowestEffort(base, driver);
  // Only the instance's own options: global defaults could name another account.
  const routed = resolveTextGenerationInputForSelection(
    { ...selection, provider: driver, instanceId: instance.instanceId } as ModelSelection,
    providerStartOptionsFromInstance(instance),
  );
  return routed ? { ...routed, source } : null;
}
