import { Schema, SchemaTransformation } from "effect";
import { IsoDateTime, NonNegativeInt, TrimmedString } from "./baseSchemas";
import { DEFAULT_GIT_TEXT_GENERATION_MODEL } from "./model";
import { ModelSelection, ProviderKind, RuntimeMode, ThreadEnvironmentMode } from "./orchestration";
import { ProviderInstanceConfigMap, ProviderInstanceId } from "./providerInstance";

const StringSetting = TrimmedString.check(Schema.isMaxLength(4096));
const CustomModels = Schema.Array(Schema.String.check(Schema.isMaxLength(256))).pipe(
  Schema.withDecodingDefault(() => []),
);
export const DEFAULT_CODEX_ACCOUNT_ID = "default";

// How long an idle side chat stays usable before the server expires it.
export const SidechatExpiry = Schema.Literals(["1h", "24h", "never"]);
export type SidechatExpiry = typeof SidechatExpiry.Type;
export const THREAD_TITLE_MAX_WORDS_OPTIONS = [3, 4, 5, 6, 7, 8] as const;
export const ThreadTitleMaxWords = Schema.Literals(THREAD_TITLE_MAX_WORDS_OPTIONS);
export type ThreadTitleMaxWords = typeof ThreadTitleMaxWords.Type;
export const DEFAULT_THREAD_TITLE_MAX_WORDS: ThreadTitleMaxWords = 6;

export const SourceControlWritingStyle = Schema.Literals(["repository", "conventional", "custom"]);
export type SourceControlWritingStyle = typeof SourceControlWritingStyle.Type;
export const MAX_SOURCE_CONTROL_CUSTOM_INSTRUCTIONS_LENGTH = 4096;
export const SourceControlCustomInstructions = Schema.String.check(
  Schema.isMaxLength(MAX_SOURCE_CONTROL_CUSTOM_INSTRUCTIONS_LENGTH),
);

export const CodexAccountId = TrimmedString.check(Schema.isMaxLength(64));
export type CodexAccountId = typeof CodexAccountId.Type;

export const CodexAccountConfig = Schema.Struct({
  id: CodexAccountId,
  label: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  homePath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  shadowHomePath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
});
export type CodexAccountConfig = typeof CodexAccountConfig.Type;

const CodexAccountConfigs = Schema.Array(CodexAccountConfig).pipe(
  Schema.withDecodingDefault(() => []),
);

const ProviderSettingsBase = {
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  customModels: CustomModels,
};

export const CodexServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "codex")),
  homePath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  accounts: CodexAccountConfigs,
  selectedAccountId: CodexAccountId.pipe(
    Schema.withDecodingDefault(() => DEFAULT_CODEX_ACCOUNT_ID),
  ),
});
export type CodexServerProviderSettings = typeof CodexServerProviderSettings.Type;

export const ClaudeServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "claude")),
  homePath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  launchArgs: Schema.String.check(Schema.isMaxLength(4096)).pipe(
    Schema.withDecodingDefault(() => ""),
  ),
  // Claude Code keeps Artifact publishing (and `/design`, `/slides`) off for
  // Agent SDK sessions unless the host opts in.
  enableArtifacts: Schema.Boolean.pipe(Schema.withDecodingDefault(() => false)),
  // On by default: resuming a large session after a long pause re-caches the
  // whole history in one request, which can take several percent of a usage
  // window. Synara asks the way Claude Code's interactive resume prompt does;
  // embedded (SDK) Claude Code alone never asks.
  confirmColdCacheResume: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
});
export type ClaudeServerProviderSettings = typeof ClaudeServerProviderSettings.Type;

export const TURN_IDLE_TIMEOUT_CHOICES = [
  "default",
  "5",
  "10",
  "15",
  "20",
  "30",
  "60",
  "120",
  "off",
] as const;
export const TurnIdleTimeout = Schema.Literals(TURN_IDLE_TIMEOUT_CHOICES);
export type TurnIdleTimeout = typeof TurnIdleTimeout.Type;

export const AntigravityServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "agy")),
});
export type AntigravityServerProviderSettings = typeof AntigravityServerProviderSettings.Type;

export const GrokServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "grok")),
});
export type GrokServerProviderSettings = typeof GrokServerProviderSettings.Type;

export const DroidServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "droid")),
});
export type DroidServerProviderSettings = typeof DroidServerProviderSettings.Type;

export const CursorServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "cursor-agent")),
  apiEndpoint: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
});
export type CursorServerProviderSettings = typeof CursorServerProviderSettings.Type;

export const OpenCodeServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "opencode")),
  serverUrl: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  serverPasswordConfigured: Schema.Boolean.pipe(Schema.withDecodingDefault(() => false)),
  experimentalWebSockets: Schema.Boolean.pipe(Schema.withDecodingDefault(() => false)),
});
export type OpenCodeServerProviderSettings = typeof OpenCodeServerProviderSettings.Type;

export const PiServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "pi")),
  agentDir: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
});
export type PiServerProviderSettings = typeof PiServerProviderSettings.Type;
export const OmpServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "omp")),
  agentDir: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
});
export type OmpServerProviderSettings = typeof OmpServerProviderSettings.Type;

export const DevinServerProviderSettings = Schema.Struct({
  ...ProviderSettingsBase,
  binaryPath: StringSetting.pipe(Schema.withDecodingDefault(() => "devin")),
});
export type DevinServerProviderSettings = typeof DevinServerProviderSettings.Type;

const DisabledSkillNames = Schema.Array(Schema.String.check(Schema.isMaxLength(256))).pipe(
  Schema.withDecodingDefault(() => []),
);
// User-level skill toggles. Skills are keyed by lowercased name because the
// unified catalog dedupes provider copies of the same skill by name.
export const SkillsServerSettings = Schema.Struct({
  disabled: DisabledSkillNames,
});
export type SkillsServerSettings = typeof SkillsServerSettings.Type;

// Keep-awake behaviour for macOS `caffeinate`. "agent" keeps the machine awake
// only while at least one agent turn is running.
export const KeepAwakeMode = Schema.Literals(["always", "agent", "off"]);
export type KeepAwakeMode = typeof KeepAwakeMode.Type;
export const DEFAULT_KEEP_AWAKE_MODE: KeepAwakeMode = "off";

// What a new chat's composer starts from on every client of this server. Clients
// write it when the user changes a new chat's model, effort, speed or access mode,
// and follow other clients' changes live through settings updates.
export const NewThreadDefaults = Schema.Struct({
  // The last selection used on each provider instance, so switching provider
  // restores that provider's own model and options.
  modelSelectionByProvider: Schema.Record(ProviderInstanceId, ModelSelection).pipe(
    Schema.withDecodingDefault(() => ({})),
  ),
  // The provider instance a new chat starts on; null until one is chosen.
  activeProvider: Schema.NullOr(ProviderInstanceId).pipe(Schema.withDecodingDefault(() => null)),
  // Null until chosen; new chats then start in DEFAULT_RUNTIME_MODE.
  runtimeMode: Schema.NullOr(RuntimeMode).pipe(Schema.withDecodingDefault(() => null)),
});
export type NewThreadDefaults = typeof NewThreadDefaults.Type;

// The connected Synara host transcribes locally unless the user chooses a
// mode that allows sending audio to ChatGPT.
export const VOICE_ENGINE_MODES = ["on-device", "auto-with-cloud-fallback", "cloud"] as const;
export const VoiceEngineMode = Schema.Literals(VOICE_ENGINE_MODES);
export type VoiceEngineMode = typeof VoiceEngineMode.Type;
export const DEFAULT_VOICE_ENGINE_MODE: VoiceEngineMode = "on-device";
// The draft used "auto" as a default, so a stored value cannot prove consent.
const StoredVoiceEngineMode = Schema.Literals([...VOICE_ENGINE_MODES, "auto"]).pipe(
  Schema.decodeTo(
    VoiceEngineMode,
    SchemaTransformation.transform({
      decode: (value): VoiceEngineMode => (value === "auto" ? DEFAULT_VOICE_ENGINE_MODE : value),
      encode: (value) => value,
    }),
  ),
);

export const VoiceVocabularyBoost = Schema.Literals(["off", "light", "normal", "strong"]);
export type VoiceVocabularyBoost = typeof VoiceVocabularyBoost.Type;
export const DEFAULT_VOICE_VOCABULARY_BOOST: VoiceVocabularyBoost = "normal";

// One term the dictation engine biases toward: a plain name, or the name plus
// spellings a transcript may show instead ("sounds like").
export const VoiceVocabularyEntry = Schema.Struct({
  term: TrimmedString.check(Schema.isMaxLength(64)),
  soundsLike: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).pipe(
    Schema.withDecodingDefault(() => []),
  ),
});
export type VoiceVocabularyEntry = typeof VoiceVocabularyEntry.Type;

export const VoiceSettings = Schema.Struct({
  engine: StoredVoiceEngineMode.pipe(Schema.withDecodingDefault(() => DEFAULT_VOICE_ENGINE_MODE)),
  // Empty means the catalog default for the chosen language.
  model: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  // BCP-47 primary subtag ("en", "de", "zh", "yue"); empty means auto.
  language: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  vocabulary: Schema.Array(VoiceVocabularyEntry).pipe(Schema.withDecodingDefault(() => [])),
  vocabularyBoost: VoiceVocabularyBoost.pipe(
    Schema.withDecodingDefault(() => DEFAULT_VOICE_VOCABULARY_BOOST),
  ),
  // Explicit path to the Hex helper; empty searches the bundled copy and PATH.
  enginePath: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
});
export type VoiceSettings = typeof VoiceSettings.Type;

export const ServerSettings = Schema.Struct({
  autoResumeAfterUsageLimits: Schema.Boolean.pipe(Schema.withDecodingDefault(() => false)),
  // Server-owned epoch: disabling invalidates pending waits across a rapid re-enable/restart.
  usageLimitRecoveryEpoch: NonNegativeInt.pipe(Schema.withDecodingDefault(() => 0)),
  enableAssistantStreaming: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  enableProviderUpdateChecks: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  keepAwakeMode: KeepAwakeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_KEEP_AWAKE_MODE)),
  turnIdleTimeout: TurnIdleTimeout.pipe(Schema.withDecodingDefault(() => "default" as const)),
  lowerProviderProcessPriority: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  defaultThreadEnvMode: ThreadEnvironmentMode.pipe(Schema.withDecodingDefault(() => "local")),
  addProjectBaseDirectory: StringSetting.pipe(Schema.withDecodingDefault(() => "")),
  // The GitHub inbox reads one repository per project (the preferred remote). When true it also
  // reads the project's other GitHub remotes, such as the upstream of a fork.
  githubInboxIncludeUpstreams: Schema.Boolean.pipe(Schema.withDecodingDefault(() => false)),
  // Inbox chat recaps (Beta): a short AI recap of each chat when its turn ends, written with the
  // text-generation model above. Inert where the feature is off (Stable).
  inboxChatRecapsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  sidechatExpiry: SidechatExpiry.pipe(Schema.withDecodingDefault(() => "1h")),
  threadTitleMaxWords: ThreadTitleMaxWords.pipe(
    Schema.withDecodingDefault(() => DEFAULT_THREAD_TITLE_MAX_WORDS),
  ),
  sourceControlWritingStyle: SourceControlWritingStyle.pipe(
    Schema.withDecodingDefault(() => "repository"),
  ),
  sourceControlCustomInstructions: SourceControlCustomInstructions.pipe(
    Schema.withDecodingDefault(() => ""),
  ),
  // Ends the description of a pull request Synara creates with a "Created with Synara" link.
  gitAttributionEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(() => true)),
  textGenerationModelSelection: ModelSelection.pipe(
    Schema.withDecodingDefault(() => ({
      provider: "codex" as const,
      model: DEFAULT_GIT_TEXT_GENERATION_MODEL,
    })),
  ),
  providers: Schema.Struct({
    codex: CodexServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    claudeAgent: ClaudeServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    cursor: CursorServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    devin: DevinServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    antigravity: AntigravityServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    grok: GrokServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    droid: DroidServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    opencode: OpenCodeServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    pi: PiServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
    omp: OmpServerProviderSettings.pipe(Schema.withDecodingDefault(() => ({}))),
  }).pipe(Schema.withDecodingDefault(() => ({}))),
  providerInstances: ProviderInstanceConfigMap.pipe(Schema.withDecodingDefault(() => ({}))),
  voice: VoiceSettings.pipe(Schema.withDecodingDefault(() => ({}))),
  skills: SkillsServerSettings.pipe(Schema.withDecodingDefault(() => ({}))),
  newThreadDefaults: NewThreadDefaults.pipe(Schema.withDecodingDefault(() => ({}))),
  // When the first-run welcome tour was completed or skipped. Server-backed so a
  // browser-storage reset does not replay setup on an already configured install.
  onboardingCompletedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type ServerSettings = typeof ServerSettings.Type;

export const DEFAULT_SERVER_SETTINGS: ServerSettings = Schema.decodeSync(ServerSettings)({});

// Public settings are structurally separate so the RPC contract can remain an
// explicitly redacted boundary if server-only settings gain more fields later.
export const ServerSettingsView = ServerSettings;
export type ServerSettingsView = typeof ServerSettingsView.Type;

export const DEFAULT_SERVER_SETTINGS_VIEW: ServerSettingsView = Schema.decodeSync(
  ServerSettingsView,
)({});

const ModelSelectionPatch = Schema.Struct({
  provider: Schema.optionalKey(ProviderKind),
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  options: Schema.optionalKey(Schema.Unknown),
});

const ProviderSettingsBasePatch = {
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(StringSetting),
  customModels: Schema.optionalKey(CustomModels),
};

export const ServerSettingsPatch = Schema.Struct({
  autoResumeAfterUsageLimits: Schema.optionalKey(Schema.Boolean),
  enableAssistantStreaming: Schema.optionalKey(Schema.Boolean),
  enableProviderUpdateChecks: Schema.optionalKey(Schema.Boolean),
  keepAwakeMode: Schema.optionalKey(KeepAwakeMode),
  turnIdleTimeout: Schema.optionalKey(TurnIdleTimeout),
  lowerProviderProcessPriority: Schema.optionalKey(Schema.Boolean),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvironmentMode),
  addProjectBaseDirectory: Schema.optionalKey(StringSetting),
  githubInboxIncludeUpstreams: Schema.optionalKey(Schema.Boolean),
  inboxChatRecapsEnabled: Schema.optionalKey(Schema.Boolean),
  sidechatExpiry: Schema.optionalKey(SidechatExpiry),
  threadTitleMaxWords: Schema.optionalKey(ThreadTitleMaxWords),
  sourceControlWritingStyle: Schema.optionalKey(SourceControlWritingStyle),
  sourceControlCustomInstructions: Schema.optionalKey(SourceControlCustomInstructions),
  gitAttributionEnabled: Schema.optionalKey(Schema.Boolean),
  textGenerationModelSelection: Schema.optionalKey(ModelSelectionPatch),
  providers: Schema.optionalKey(
    Schema.Struct({
      codex: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          homePath: Schema.optionalKey(StringSetting),
          accounts: Schema.optionalKey(CodexAccountConfigs),
          selectedAccountId: Schema.optionalKey(CodexAccountId),
        }),
      ),
      claudeAgent: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          homePath: Schema.optionalKey(StringSetting),
          launchArgs: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
          enableArtifacts: Schema.optionalKey(Schema.Boolean),
          confirmColdCacheResume: Schema.optionalKey(Schema.Boolean),
        }),
      ),
      cursor: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          apiEndpoint: Schema.optionalKey(StringSetting),
        }),
      ),
      antigravity: Schema.optionalKey(Schema.Struct(ProviderSettingsBasePatch)),
      grok: Schema.optionalKey(Schema.Struct(ProviderSettingsBasePatch)),
      droid: Schema.optionalKey(Schema.Struct(ProviderSettingsBasePatch)),
      opencode: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          serverUrl: Schema.optionalKey(StringSetting),
          serverPassword: Schema.optionalKey(StringSetting),
          experimentalWebSockets: Schema.optionalKey(Schema.Boolean),
        }),
      ),
      pi: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          binaryPath: Schema.optionalKey(StringSetting),
          agentDir: Schema.optionalKey(StringSetting),
        }),
      ),
      devin: Schema.optionalKey(Schema.Struct(ProviderSettingsBasePatch)),
      omp: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsBasePatch,
          binaryPath: Schema.optionalKey(StringSetting),
          agentDir: Schema.optionalKey(StringSetting),
        }),
      ),
    }),
  ),
  providerInstances: Schema.optionalKey(ProviderInstanceConfigMap),
  voice: Schema.optionalKey(
    Schema.Struct({
      engine: Schema.optionalKey(StoredVoiceEngineMode),
      model: Schema.optionalKey(StringSetting),
      language: Schema.optionalKey(StringSetting),
      vocabulary: Schema.optionalKey(Schema.Array(VoiceVocabularyEntry)),
      vocabularyBoost: Schema.optionalKey(VoiceVocabularyBoost),
      enginePath: Schema.optionalKey(StringSetting),
    }),
  ),
  skills: Schema.optionalKey(
    Schema.Struct({
      disabled: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(256)))),
    }),
  ),
  newThreadDefaults: Schema.optionalKey(
    Schema.Struct({
      // Each named provider instance's selection is replaced whole; the others are kept.
      modelSelectionByProvider: Schema.optionalKey(
        Schema.Record(ProviderInstanceId, ModelSelection),
      ),
      activeProvider: Schema.optionalKey(Schema.NullOr(ProviderInstanceId)),
      runtimeMode: Schema.optionalKey(Schema.NullOr(RuntimeMode)),
    }),
  ),
  onboardingCompletedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type ServerSettingsPatch = typeof ServerSettingsPatch.Type;

export class ServerSettingsError extends Schema.TaggedErrorClass<ServerSettingsError>()(
  "ServerSettingsError",
  {
    settingsPath: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Server settings error at ${this.settingsPath}: ${this.detail}`;
  }
}
