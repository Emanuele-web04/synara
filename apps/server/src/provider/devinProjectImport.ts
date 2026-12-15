// FILE: provider/devinProjectImport.ts
// Purpose: Discover Devin CLI/Desktop conversations for project import and read
// one conversation's visible transcript as importable messages. Reads the local
// session store only; it never starts Devin, resumes a session, or sends a turn.
// Layer: Provider history import.
// Exports: discoverDevinProjects, lookupDevinSession, readDevinImportHistory.

import * as crypto from "node:crypto";
import path from "node:path";
import { realpath } from "node:fs/promises";
import { workspaceRootsEqual } from "@synara/shared/threadWorkspace";

import {
  MessageId,
  PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
  type ThreadHandoffImportedMessage,
} from "@synara/contracts";

import {
  defaultDevinStorePath,
  findDevinSession,
  listDevinSessions,
  readDevinSession,
  type DevinSessionRow,
} from "./devinSessionHistory.ts";
import type { NativeProjectImportCatalog } from "./projectImportTypes.ts";

// Prompts Synara injected while hosting a session carry this policy block;
// imported history shows only the user's own text.
const SYNARA_HOST_CONTEXT_PATTERN = /<synara_host_context>[\s\S]*?<\/synara_host_context>/gu;

export interface DevinProjectImportInput {
  /** Test override for the store path; defaults to the platform's Devin data dir. */
  readonly dbPath?: string;
}

/**
 * Group the store's sessions into import projects the way the other providers
 * are grouped: one project per working directory, sessions newest first.
 */
export async function discoverDevinProjects(
  input: DevinProjectImportInput & { readonly limit?: number } = {},
): Promise<NativeProjectImportCatalog> {
  const sourceHome = input.dbPath ?? defaultDevinStorePath();
  const limit = Math.max(
    0,
    Math.min(
      input.limit ?? PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
      PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
    ),
  );
  const rows = await listDevinSessions({ dbPath: sourceHome, limit: limit + 1 });
  const truncated = rows.length > limit;
  return devinCatalog(sourceHome, truncated ? rows.slice(0, limit) : rows, truncated);
}

export async function lookupDevinSession(input: {
  readonly dbPath: string;
  readonly sessionId: string;
}): Promise<NativeProjectImportCatalog> {
  const row = await findDevinSession(input);
  return devinCatalog(input.dbPath, row ? [row] : []);
}

function devinCatalog(
  sourceHome: string,
  rows: ReadonlyArray<DevinSessionRow>,
  truncated = false,
): NativeProjectImportCatalog {
  const projects = new Map<string, NativeProjectImportCatalog["projects"][number]>();
  const sessions: Array<NativeProjectImportCatalog["sessions"][number]> = [];
  for (const row of rows) {
    if (!path.isAbsolute(row.workingDirectory)) continue;
    const cwd = path.normalize(row.workingDirectory);
    const updatedAt = row.lastActivityAt ?? row.createdAt;
    if (updatedAt === null) continue;
    const title = row.title?.trim() || path.basename(cwd) || cwd;
    projects.set(cwd, { id: cwd, title: path.basename(cwd) || cwd, roots: [cwd] });
    sessions.push({
      id: row.sessionId,
      title,
      cwd,
      projectId: cwd,
      createdAt: row.createdAt ?? updatedAt,
      updatedAt,
      archived: false,
    });
  }
  return {
    sourceHome,
    projects: [...projects.values()].toSorted((left, right) => left.id.localeCompare(right.id)),
    sessions,
    ...(truncated ? { truncated } : {}),
  };
}

export interface DevinImportHistoryPage {
  readonly messages: ReadonlyArray<ThreadHandoffImportedMessage>;
  readonly nextCursor: string | null;
}

/**
 * Visible transcript of one Devin session as import messages. The store holds
 * the whole local conversation, so one page is complete and there is no older
 * cursor to page back to.
 */
export async function readDevinImportHistory(
  input: DevinProjectImportInput & {
    readonly sessionId: string;
    readonly importedAt: string;
    readonly sourceCwd?: string;
  },
): Promise<DevinImportHistoryPage> {
  const { session, messages: nodes } = await readDevinSession({
    ...(input.dbPath ? { dbPath: input.dbPath } : {}),
    sessionId: input.sessionId,
  });
  if (
    input.sourceCwd &&
    !workspaceRootsEqual(
      await realpath(session.workingDirectory).catch(() =>
        path.normalize(session.workingDirectory),
      ),
      input.sourceCwd,
      { platform: process.platform },
    )
  )
    throw new Error("Transcript folder changed. Refresh and retry.");
  const seen = new Set<string>();
  let previousTime = -Infinity;
  const messages: Array<ThreadHandoffImportedMessage> = [];
  for (const node of nodes) {
    const text =
      node.role === "assistant"
        ? node.content
        : node.role === "user" && node.isUserInput
          ? node.content.replace(SYNARA_HOST_CONTEXT_PATTERN, "").trim()
          : "";
    if (text.trim().length === 0) continue;
    // Numeric node IDs must stay distinct from provider-supplied strings.
    const identity = JSON.stringify([input.sessionId, node.messageId ?? node.nodeId]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    // Projections break timestamp ties by ID. Preserve parent order instead.
    const timestamp = Date.parse(node.createdAt ?? input.importedAt);
    previousTime = Math.max(timestamp, previousTime + 1);
    const createdAt = new Date(previousTime).toISOString();
    messages.push({
      messageId: MessageId.makeUnsafe(
        `devin-import-${crypto.createHash("sha256").update(identity).digest("hex").slice(0, 32)}`,
      ),
      role: node.role === "user" ? "user" : "assistant",
      text,
      createdAt,
      updatedAt: createdAt,
    });
  }
  return { messages, nextCursor: null };
}
