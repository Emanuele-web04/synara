// Prepares an isolated Claude copy and records its native ID before publishing it.
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { restoreClaudeImportedCopyDates } from "./claudeImportedCopyDates.ts";
import { relocateClaudeImportedCopy } from "./claudeImportedCopyRelocation.ts";
import { findClaudeSessionTranscriptPath } from "./claudeProjectImport.ts";
import { forkClaudeSessionInEnvironment } from "./claudeSessionStore.ts";

type ClaudeImportCopyIdentity = {
  readonly stateDir: string;
  readonly threadId: string;
  readonly sourceConfigDir: string;
  readonly sourceSessionId: string;
};

function importCopyDirectory(input: ClaudeImportCopyIdentity): string {
  const key = createHash("sha256")
    .update(JSON.stringify([input.threadId, input.sourceSessionId]))
    .digest("hex");
  return path.join(input.stateDir, "claude-import-copies", key);
}

async function readImportReceipt(input: ClaudeImportCopyIdentity, directory: string) {
  let content: string;
  try {
    content = await readFile(path.join(directory, "copy-id"), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  const receipt: { sessionId?: unknown; sourceConfigDir?: unknown } = JSON.parse(content);
  if (
    receipt.sourceConfigDir !== input.sourceConfigDir ||
    typeof receipt.sessionId !== "string" ||
    receipt.sessionId === input.sourceSessionId
  ) {
    throw new Error("The prepared Claude copy does not match the selected source.");
  }
  return { sessionId: receipt.sessionId };
}

/** Publish only after the provider binding owns the copy ID durably. */
export async function publishPreparedClaudeImportCopy(
  input: ClaudeImportCopyIdentity & { readonly sessionId: string },
): Promise<void> {
  const directory = importCopyDirectory(input);
  const receipt = await readImportReceipt(input, directory);
  if (!receipt) return;
  if (receipt.sessionId !== input.sessionId) {
    throw new Error("The prepared Claude copy does not match the provider binding.");
  }
  await relocateClaudeImportedCopy({
    sessionId: receipt.sessionId,
    fromConfigDir: directory,
    toConfigDir: input.sourceConfigDir,
  });
  await rm(directory, { recursive: true, force: true });
}

export function claudeImportCopy(
  input: ClaudeImportCopyIdentity & {
    readonly sourceCwd: string | undefined;
    readonly environment: NodeJS.ProcessEnv | undefined;
  },
) {
  const directory = importCopyDirectory(input);
  const receipt = path.join(directory, "copy-id");
  const cleanup = () => rm(directory, { recursive: true, force: true });

  return {
    recover: () => readImportReceipt(input, directory),
    async prepare(upToMessageId: string, sourceMessages: ReadonlyArray<SessionMessage>) {
      // A retry can discard an unpublished staging directory. The source store
      // is untouched until the repaired copy and its receipt both exist.
      await cleanup();
      const source = await findClaudeSessionTranscriptPath({
        sessionId: input.sourceSessionId,
        configDir: input.sourceConfigDir,
      });
      if (!source) throw new Error("The source Claude transcript could not be found.");
      const projectDir = path.join(directory, "projects", path.basename(path.dirname(source)));
      await mkdir(projectDir, { recursive: true, mode: 0o700 });
      const stagedSource = path.join(projectDir, path.basename(source));
      try {
        await copyFile(source, stagedSource);
        const { sessionId } = await forkClaudeSessionInEnvironment({
          sessionId: input.sourceSessionId,
          dir: input.sourceCwd,
          upToMessageId,
          environment: { ...input.environment, CLAUDE_CONFIG_DIR: directory },
        });
        await restoreClaudeImportedCopyDates({
          sourceSessionId: input.sourceSessionId,
          copiedSessionId: sessionId,
          sourceMessages,
          configDir: directory,
        });
        await rm(stagedSource);
        await writeFile(
          `${receipt}.tmp`,
          JSON.stringify({ sessionId, sourceConfigDir: input.sourceConfigDir }),
          { flag: "wx", mode: 0o600, flush: true },
        );
        await rename(`${receipt}.tmp`, receipt);
        return { sessionId };
      } catch (cause) {
        await cleanup().catch(() => {});
        throw cause;
      }
    },
  };
}
