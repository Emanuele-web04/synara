import { createHash } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { Schema } from "effect";

import { findClaudeSessionTranscriptPath } from "./claudeProjectImport.ts";
import { claudeAccountSessionStore, forkClaudeSessionInEnvironment } from "./claudeSessionStore.ts";

const isUuid = Schema.is(Schema.String.check(Schema.isUUID(undefined)));

interface Entry {
  type: string;
  subtype?: string;
  sessionId?: string;
  uuid?: string;
  parentUuid?: string;
  logicalParentUuid?: string;
  compactMetadata?: { trigger?: string };
  isSidechain?: boolean;
  forkedFrom?: { sessionId?: string; messageUuid?: string };
  message?: { content?: unknown; stop_reason?: string };
  attachment?: { type?: string };
  toolUseResult?: { backgroundTaskId?: string };
  isCompactSummary?: boolean;
  operation?: string;
  content?: unknown;
  customTitle?: string;
}

function* entries(bytes: Buffer) {
  for (const line of bytes.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const row: Entry = JSON.parse(line);
    if (typeof row?.type !== "string") throw new Error("Invalid Claude transcript.");
    yield row;
  }
}

function checkCut(bytes: Buffer, sessionId: string, assistantUuid: string, sourceId?: string) {
  let last: Entry | undefined;
  let title: string | undefined;
  for (const row of entries(bytes)) {
    if (row.type === "custom-title") title = row.customTitle;
    if (row.isSidechain) continue;
    // Resuming a copied task can deliver its notification to the wrong session.
    if (row.toolUseResult?.backgroundTaskId || row.attachment?.type === "queued_command") {
      throw new Error("Claude transcript contains background work.");
    }
    if (row.type === "user" || row.type === "assistant" || row.subtype === "compact_boundary") {
      last = row;
    }
  }
  if (
    last?.type !== "assistant" ||
    last.sessionId !== sessionId ||
    !isUuid(last.uuid) ||
    !["end_turn", "stop_sequence"].includes(last.message?.stop_reason ?? "") ||
    (sourceId
      ? last.forkedFrom?.sessionId !== sourceId || last.forkedFrom.messageUuid !== assistantUuid
      : last.uuid !== assistantUuid)
  ) {
    throw new Error("Claude session moved past the compaction cut.");
  }
  return { uuid: last.uuid, title };
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function transcript(file: string) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) {
    throw new Error("Unsupported Claude transcript.");
  }
  return readFile(file);
}

interface Copy {
  source: string;
  sourceId: string;
  assistantUuid: string;
  sourceHash: string;
  file: string;
  cut: string;
  title: string | undefined;
  length: number;
  prefixHash: string;
  verifiedHash?: string;
}

// The SDK remaps every UUID. Only accept a native boundary on the copied cut,
// followed by its summary and /compact's own local command records.
async function inspect(copy: Copy, copyId: string) {
  const bytes = await transcript(copy.file);
  const hash = digest(bytes);
  if (copy.verifiedHash) {
    return hash === copy.verifiedHash ? { hash, compacted: true } : undefined;
  }
  if (digest(bytes.subarray(0, copy.length)) !== copy.prefixHash) return;
  let boundary: string | undefined;
  let compacted = false;
  for (const row of entries(bytes.subarray(copy.length))) {
    if (
      (row.sessionId !== undefined && row.sessionId !== copyId) ||
      row.type === "assistant" ||
      row.attachment?.type === "queued_command" ||
      (row.type === "custom-title" && row.customTitle !== copy.title) ||
      (row.type === "queue-operation" && row.operation === "enqueue" && row.content !== "/compact")
    ) {
      return;
    }
    if (row.type === "system" && row.subtype === "compact_boundary") {
      if (
        boundary ||
        row.sessionId !== copyId ||
        row.compactMetadata?.trigger !== "manual" ||
        row.logicalParentUuid !== copy.cut ||
        !isUuid(row.uuid)
      ) {
        return;
      }
      boundary = row.uuid;
    } else if (row.type === "user") {
      const content = row.message?.content;
      if (typeof content !== "string") return;
      if (row.isCompactSummary === true) {
        if (
          !boundary ||
          compacted ||
          row.sessionId !== copyId ||
          !isUuid(row.uuid) ||
          row.parentUuid !== boundary ||
          !content.trim()
        ) {
          return;
        }
        compacted = true;
      } else if (
        !/^(<local-command-(caveat|stdout)>|<command-name>\/compact<\/command-name>)/.test(content)
      ) {
        return;
      }
    }
  }
  return { hash, compacted };
}

export function makeClaudeCompactionCopyStore({
  cwd,
  env,
}: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}) {
  const { configDir, environment } = claudeAccountSessionStore(env);
  const owned = new Map<string, Copy>();
  return {
    async fork(sourceId: string, assistantUuid: string) {
      if (!isUuid(sourceId) || !isUuid(assistantUuid)) {
        throw new Error("Invalid Claude compaction cut.");
      }
      const source = await findClaudeSessionTranscriptPath({ sessionId: sourceId, configDir });
      if (!source) throw new Error("Missing Claude source transcript.");
      const original = await transcript(source);
      checkCut(original, sourceId, assistantUuid);
      const sourceHash = digest(original);
      const { sessionId } = await forkClaudeSessionInEnvironment({
        sessionId: sourceId,
        dir: cwd,
        environment,
        upToMessageId: assistantUuid,
      });
      if (!isUuid(sessionId) || sessionId === sourceId) throw new Error("Invalid Claude fork.");
      const file = path.join(path.dirname(source), sessionId + ".jsonl");
      const bytes = await transcript(file);
      const { uuid, title } = checkCut(bytes, sessionId, assistantUuid, sourceId);
      owned.set(sessionId, {
        source,
        sourceId,
        assistantUuid,
        sourceHash,
        file,
        cut: uuid,
        title,
        length: bytes.length,
        prefixHash: digest(bytes),
      });
      return sessionId;
    },
    async verify(sourceId: string, assistantUuid: string, copyId: string) {
      const copy = owned.get(copyId);
      if (!copy || copy.sourceId !== sourceId || copy.assistantUuid !== assistantUuid) return false;
      try {
        const result = await inspect(copy, copyId);
        if (
          !result?.compacted ||
          digest(await transcript(copy.source)) !== copy.sourceHash ||
          owned.get(copyId) !== copy
        ) {
          return false;
        }
        copy.verifiedHash = result.hash;
        return true;
      } catch {
        return false;
      }
    },
    async discard(copyId: string) {
      const copy = owned.get(copyId);
      if (!copy) return;
      owned.delete(copyId);
      // Keep ambiguous or externally resumed forks. Never remove sidecar directories.
      if (await inspect(copy, copyId).catch(() => undefined)) await unlink(copy.file);
    },
  };
}
