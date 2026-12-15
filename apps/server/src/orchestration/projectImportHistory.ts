import type {
  ProjectImportProvider,
  ProviderInstanceId,
  ProviderStartOptions,
  ThreadHandoffImportedMessage,
  ThreadId,
} from "@synara/contracts";
import { piSessionIdFromPath } from "@synara/shared/projectImport";
import { Data, Effect } from "effect";
import { parseDevinResume } from "../provider/acp/DevinAcpSupport";
import { readClaudeImportMessageDates } from "../provider/claudeProjectImport";
import { readLocalTranscript } from "../provider/localTranscriptImport";
import { readExportHistory, transcriptPage } from "../provider/exportProjectImport";
import { readDevinImportHistory } from "../provider/devinProjectImport";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import {
  readClaudeSessionMessagesInEnvironment,
  readClaudeSessionMessagePageInEnvironment,
} from "../provider/claudeSessionStore";
import { mapClaudeSessionMessages, mapCodexSnapshotMessages } from "./importedThreadMessages";

export class ProjectImportError extends Data.TaggedError("ProjectImportError")<{
  readonly message: string;
}> {}

export const projectImportPromise = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new ProjectImportError({ message: cause instanceof Error ? cause.message : String(cause) }),
  });

export function nativeImportId(provider: ProjectImportProvider, cursor: unknown): string | null {
  if (provider === "devin") return parseDevinResume(cursor)?.sessionId ?? null;
  if ((provider === "opencode" || provider === "antigravity") && typeof cursor === "string")
    return cursor.trim() || null;
  if (provider === "pi") {
    const file =
      typeof cursor === "string"
        ? cursor
        : (cursor as { sessionFile?: unknown } | null)?.sessionFile;
    return typeof file === "string" ? (piSessionIdFromPath(file) ?? null) : null;
  }
  if (!cursor || typeof cursor !== "object") return null;
  if (provider !== "codex" && provider !== "claudeAgent") {
    const record = cursor as Record<string, unknown>;
    const id = provider === "opencode" ? record.openCodeSessionId : record.sessionId;
    return typeof id === "string" && id ? id : null;
  }
  const value =
    provider === "codex"
      ? (cursor as { threadId?: unknown }).threadId
      : (cursor as { resume?: unknown }).resume;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export interface ReadProjectImportHistoryInput {
  readonly provider: ProjectImportProvider;
  readonly threadId: ThreadId;
  readonly nativeId: string;
  readonly transcriptFile?: string | undefined;
  readonly unassigned?: boolean | undefined;
  readonly sync?: boolean | undefined;
  readonly codexImportHome?: string | undefined;
  readonly codexImportGeneration?: string | undefined;
  readonly sourceHome: string;
  readonly sourceCwd: string;
  readonly sourceCreatedAt: string;
  readonly providerOptions?: ProviderStartOptions | undefined;
  readonly providerInstanceId?: ProviderInstanceId;
  /** Claude account environment when its config dir is not the server's own. */
  readonly claudeEnvironment?: NodeJS.ProcessEnv | undefined;
  readonly cwd?: string | undefined;
  readonly cursor?: string;
  /** Upper date boundary of the already imported newer page. */
  readonly before?: string | undefined;
}

export interface ProjectImportHistoryPage {
  readonly messages: ReadonlyArray<ThreadHandoffImportedMessage>;
  readonly nextCursor: string | null;
}

function orderOlderPage(
  messages: ReadonlyArray<ThreadHandoffImportedMessage>,
  before: string | undefined,
): ReadonlyArray<ThreadHandoffImportedMessage> {
  if (!before) return messages;
  let ceiling = Date.parse(before);
  return messages
    .toReversed()
    .map((message) => {
      ceiling = Math.min(Date.parse(message.createdAt), ceiling - 1);
      return {
        ...message,
        createdAt: new Date(ceiling).toISOString(),
        updatedAt: new Date(ceiling).toISOString(),
      };
    })
    .reverse();
}

export function makeProjectImportHistoryReader(registry: ProviderAdapterRegistryShape) {
  return Effect.fn(function* (
    input: ReadProjectImportHistoryInput,
  ): Effect.fn.Return<ProjectImportHistoryPage, unknown> {
    const file = input.transcriptFile;
    if (file)
      return yield* projectImportPromise(() =>
        readLocalTranscript({ ...input, transcriptFile: file }),
      );
    if (input.provider === "claudeAgent" && input.sync) {
      return yield* projectImportPromise(async () => {
        const [chain, dates] = await Promise.all([
          readClaudeSessionMessagesInEnvironment({
            sessionId: input.nativeId,
            dir: input.sourceCwd,
            environment: input.claudeEnvironment,
          }),
          readClaudeImportMessageDates({ sessionId: input.nativeId, configDir: input.sourceHome }),
        ]);
        const messages = mapClaudeSessionMessages({
          threadId: input.threadId,
          importedAt: input.sourceCreatedAt,
          messages: chain.map((message) => ({ ...message, timestamp: dates.get(message.uuid) })),
        });
        if (!messages.length) throw new Error("No visible Claude messages were found.");
        return transcriptPage(input.threadId, { session: input.nativeId, messages });
      });
    }
    if (input.provider === "devin") {
      // The store holds the whole conversation, so one page is complete.
      const page = yield* projectImportPromise(() =>
        readDevinImportHistory({
          dbPath: input.sourceHome,
          sourceCwd: input.sourceCwd,
          sessionId: input.nativeId,
          importedAt: input.sourceCreatedAt,
        }),
      );
      return { nextCursor: null, messages: orderOlderPage(page.messages, input.before) };
    }
    if (input.provider !== "codex" && input.provider !== "claudeAgent") {
      return yield* projectImportPromise(() => readExportHistory(input));
    }
    if (input.provider === "claudeAgent") {
      const page = yield* projectImportPromise(async () => {
        // Read the independent fork, never the original conversation.
        const [history, dates] = await Promise.all([
          readClaudeSessionMessagePageInEnvironment({
            sessionId: input.nativeId,
            dir: input.sourceCwd,
            environment: input.claudeEnvironment,
            ...(input.cursor ? { before: input.cursor } : {}),
          }),
          readClaudeImportMessageDates({ sessionId: input.nativeId, configDir: input.sourceHome }),
        ]);
        return {
          ...history,
          messages: history.messages.map((message) => ({
            ...message,
            timestamp: dates.get(message.uuid),
          })),
        };
      });
      return {
        nextCursor: page.nextCursor,
        messages: orderOlderPage(
          mapClaudeSessionMessages({
            threadId: input.threadId,
            importedAt: input.sourceCreatedAt,
            messages: page.messages,
          }),
          input.before,
        ),
      };
    }
    if (input.codexImportGeneration && !input.codexImportHome) {
      return yield* new ProjectImportError({
        message: "Synara's Codex import storage is unavailable.",
      });
    }
    const adapter = yield* registry.getByProvider("codex");
    const snapshot = adapter.readExternalThreadPage
      ? yield* adapter.readExternalThreadPage({
          externalThreadId: input.nativeId,
          ...(input.codexImportHome && input.codexImportGeneration
            ? {
                codexImportHome: input.codexImportHome,
                expectedCodexContinuationGeneration: input.codexImportGeneration,
              }
            : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
          ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
          ...(input.cwd ? { cwd: input.cwd } : {}),
        })
      : yield* new ProjectImportError({
          message: "Codex paginated history discovery is unavailable.",
        });
    return {
      nextCursor: snapshot.nextCursor,
      messages: orderOlderPage(
        mapCodexSnapshotMessages({
          threadId: input.threadId,
          importedAt: input.sourceCreatedAt,
          turns: snapshot.turns,
        }),
        input.before,
      ),
    };
  });
}
