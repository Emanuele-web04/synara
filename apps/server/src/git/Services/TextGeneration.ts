import { ServiceMap } from "effect";
import type { Effect } from "effect";
import type {
  AutomationMode,
  ChatAttachment,
  ModelSelection,
  ProviderStartOptions,
  ServerGenerateAutomationIntentResult,
  SourceControlWritingStyle,
} from "@synara/contracts";

import type { TextGenerationError } from "../Errors.ts";

/** Server-owned writing preferences; repository examples are untrusted style references. */
export interface SourceControlWritingPreferences {
  readonly style: SourceControlWritingStyle;
  readonly customInstructions: string;
  readonly recentCommitSubjects: readonly string[];
  readonly recentPrTitles: readonly string[];
}

export interface CommitMessageGenerationInput {
  writingPreferences?: SourceControlWritingPreferences;
  cwd: string;
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  codexHomePath?: string;
  /** When true, the model also returns a semantic branch name for the change. */
  includeBranch?: boolean;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface CommitMessageGenerationResult {
  subject: string;
  body: string;
  /** Only present when `includeBranch` was set on the input. */
  branch?: string | undefined;
}

export interface PrContentGenerationInput {
  writingPreferences?: SourceControlWritingPreferences;
  cwd: string;
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  /** Optional repository pull request template to fill instead of the default body shape. */
  prTemplate?: string | undefined;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface PrContentGenerationResult {
  title: string;
  body: string;
}

export interface DiffSummaryGenerationInput {
  cwd: string;
  patch: string;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface DiffSummaryGenerationResult {
  summary: string;
}

export interface BranchNameGenerationInput {
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface ThreadTitleGenerationInput {
  cwd: string;
  message: string;
  /** Regenerate from durable conversation context instead of a single first-turn prompt. */
  context?: "conversation";
  /** Word cap for the prompt and the trim; the shared default when omitted. */
  maxWords?: number;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface ThreadTitleGenerationResult {
  title: string;
}

export interface ThreadRecapGenerationInput {
  cwd: string;
  previousRecap?: string | undefined;
  newMaterial: string;
  currentState?: string | undefined;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface ThreadRecapGenerationResult {
  recap: string;
}

export interface ComposerPredictionGenerationInput {
  cwd: string;
  /** Recent visible user/assistant text, oldest first; untrusted transcript data. */
  conversation: string;
  codexHomePath?: string;
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface ComposerPredictionGenerationResult {
  /** One predicted next user message, or null when no single continuation is clear. */
  suggestion: string | null;
}

export interface AutomationIntentGenerationInput {
  cwd: string;
  message: string;
  defaultMode?: AutomationMode;
  nowIso: string;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export type AutomationIntentGenerationResult = ServerGenerateAutomationIntentResult;

export interface AutomationCompletionEvaluationInput {
  cwd: string;
  automationName: string;
  automationPrompt: string;
  stopWhen: string;
  runUserMessage: string;
  runAssistantText: string;
  threadContext?: string | undefined;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface AutomationCompletionEvaluationResult {
  stopMatched: boolean;
  confidence: number;
  reason: string;
}

export interface ProjectDigestGenerationInput {
  cwd: string;
  previousSummary?: string | undefined;
  activity: string;
  coverage: string;
  pinnedFocus: string;
  codexHomePath?: string;
  model?: string;
  modelSelection?: ModelSelection;
  providerOptions?: ProviderStartOptions;
}

export interface ProjectDigestGenerationResult {
  summary: string;
  focusItems: ReadonlyArray<{
    title: string;
    kind: "task" | "message" | "artifact" | "blocker";
    source: string;
  }>;
}

export interface MemoryNotesExtractionInput {
  cwd: string;
  /** The user's own messages, oldest first; untrusted transcript data. */
  messages: ReadonlyArray<string>;
  /** The current memory index (MEMORY.md), so what is already saved is skipped. */
  memoryIndex: string;
  codexHomePath?: string;
  /** Model to use for generation. Uses the Git writing default if not specified. */
  model?: string;
  /** Optional provider-aware selection for providers that need more than a raw model slug. */
  modelSelection?: ModelSelection;
  /** Optional provider startup overrides, such as custom binary paths or server URLs. */
  providerOptions?: ProviderStartOptions;
}

export interface MemoryNotesExtractionResult {
  /** Candidates only: the caller keeps a note only when its quote is the user's own words. */
  notes: ReadonlyArray<{ title: string; note: string; quote: string }>;
}

export type TextGenerationOperation =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateDiffSummary"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateThreadRecap"
  | "generateComposerPrediction"
  | "generateProjectDigest"
  | "generateAutomationIntent"
  | "evaluateAutomationCompletion"
  | "extractMemoryNotes";

export interface TextGenerationShape {
  readonly generateCommitMessage: (
    input: CommitMessageGenerationInput,
  ) => Effect.Effect<CommitMessageGenerationResult, TextGenerationError>;

  readonly generatePrContent: (
    input: PrContentGenerationInput,
  ) => Effect.Effect<PrContentGenerationResult, TextGenerationError>;

  readonly generateDiffSummary: (
    input: DiffSummaryGenerationInput,
  ) => Effect.Effect<DiffSummaryGenerationResult, TextGenerationError>;

  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;

  readonly generateThreadRecap: (
    input: ThreadRecapGenerationInput,
  ) => Effect.Effect<ThreadRecapGenerationResult, TextGenerationError>;

  readonly generateComposerPrediction: (
    input: ComposerPredictionGenerationInput,
  ) => Effect.Effect<ComposerPredictionGenerationResult, TextGenerationError>;
  readonly generateProjectDigest: (
    input: ProjectDigestGenerationInput,
  ) => Effect.Effect<ProjectDigestGenerationResult, TextGenerationError>;

  readonly generateAutomationIntent: (
    input: AutomationIntentGenerationInput,
  ) => Effect.Effect<AutomationIntentGenerationResult, TextGenerationError>;

  /**
   * Decide whether a completed heartbeat run satisfies its saved stop clause.
   */
  readonly evaluateAutomationCompletion: (
    input: AutomationCompletionEvaluationInput,
  ) => Effect.Effect<AutomationCompletionEvaluationResult, TextGenerationError>;

  readonly extractMemoryNotes: (
    input: MemoryNotesExtractionInput,
  ) => Effect.Effect<MemoryNotesExtractionResult, TextGenerationError>;
}

export class CodexTextGeneration extends ServiceMap.Service<
  CodexTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/CodexTextGeneration") {}

export class ClaudeTextGeneration extends ServiceMap.Service<
  ClaudeTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/ClaudeTextGeneration") {}

export class OpenCodeTextGeneration extends ServiceMap.Service<
  OpenCodeTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/OpenCodeTextGeneration") {}

export class CursorTextGeneration extends ServiceMap.Service<
  CursorTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/CursorTextGeneration") {}

export class DroidTextGeneration extends ServiceMap.Service<
  DroidTextGeneration,
  TextGenerationShape
>()("synara/git/Services/TextGeneration/DroidTextGeneration") {}

export class TextGeneration extends ServiceMap.Service<TextGeneration, TextGenerationShape>()(
  "synara/git/Services/TextGeneration",
) {}
