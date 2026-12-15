// Local, display-only history. Paths come exclusively from the server's account
// selection and directory enumeration. Never open a path supplied in a message.
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { Predicate } from "effect";
import { PROJECT_IMPORT_SOURCE_SESSION_LIMIT, type ProjectImportProvider } from "@synara/contracts";
import {
  discoverExportProjects,
  piExport,
  transcriptPage,
  visibleText,
} from "./exportProjectImport";
import { parseFactorySessionHistory } from "./FactorySessionHistory";
import { discoverOpenCodeStore, readOpenCodeStore } from "./openCodeProjectImport";
import { resolveCodexImportRollout } from "./codexImportRollout";
import type { NativeImportSession, NativeProjectImportCatalog } from "./projectImportTypes";

type Row = Record<string, unknown>;
type Message = { role: "user" | "assistant"; text: string; createdAt: string };
interface Transcript {
  session: string;
  cwd: string;
  title?: string | undefined;
  model?: string | undefined;
  messages: readonly Message[];
}
const maxBytes = 32 * 1024 * 1024;
function row(input: unknown): Row {
  if (!Predicate.isObject(input) || Array.isArray(input)) throw new Error();
  return input;
}
function date(value: unknown, fallback: string) {
  const time = typeof value === "number" || typeof value === "string" ? new Date(value) : null;
  return time && Number.isFinite(+time) ? time.toISOString() : fallback;
}

async function readFile(root: string, file: string) {
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    relative.startsWith(".." + path.sep) ||
    relative === ".." ||
    path.isAbsolute(relative) ||
    (await realpath(resolved)) !== resolved
  )
    throw new Error();
  const handle = await open(
    resolved,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > maxBytes) throw new Error();
    const bytes = Buffer.alloc(before.size);
    const { bytesRead } = await handle.read(bytes);
    const after = await handle.stat();
    if (bytesRead !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error();
    return {
      raw: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      created: before.birthtime.toISOString(),
    };
  } finally {
    await handle.close();
  }
}

function grokTranscript(rows: Row[], summary: Row, session: string, created: string): Transcript {
  const info = row(summary.info);
  if (typeof info.cwd !== "string" || info.parentSessionId) throw new Error();
  const messages: Message[] = [];
  let chunk: Message | undefined;
  for (const event of rows) {
    if (event.method !== "session/update" && event.method !== "_x.ai/session/update") continue;
    const params = row(event.params);
    if (params.sessionId && params.sessionId !== session) throw new Error();
    const update = row(params.update);
    const role =
      update.sessionUpdate === "user_message_chunk"
        ? "user"
        : update.sessionUpdate === "agent_message_chunk"
          ? "assistant"
          : null;
    if (!role) {
      chunk = undefined;
      continue;
    }
    const text = visibleText(Array.isArray(update.content) ? update.content : [update.content]);
    if (!text) continue;
    if (chunk?.role === role) chunk.text += text;
    else {
      chunk = {
        role,
        text,
        createdAt: date(event.timestamp ?? params.timestamp, date(info.createdAt, created)),
      };
      messages.push(chunk);
    }
  }
  return {
    session,
    cwd: info.cwd,
    title: typeof summary.title === "string" ? summary.title : undefined,
    messages: messages.filter((m) => m.text.trim()),
  };
}

function codexTranscript(rows: Row[]): Transcript {
  const header = rows[0];
  if (header?.type !== "session_meta") throw new Error();
  const meta = row(header.payload);
  if (typeof meta.id !== "string" || typeof meta.cwd !== "string") throw new Error();
  const messages: Message[] = [];
  let active = false;
  for (const entry of rows) {
    if (entry.type !== "event_msg") continue;
    const event = row(entry.payload);
    if (event.type === "task_started") active = true;
    if (event.type === "task_complete" || event.type === "turn_aborted") active = false;
    // Never reconstruct a rolled-back branch from an append-only log.
    if (event.type === "thread_rolled_back") throw new Error();
    const role =
      event.type === "user_message" ? "user" : event.type === "agent_message" ? "assistant" : null;
    if (!role || typeof event.message !== "string" || !event.message.trim()) continue;
    messages.push({ role, text: event.message, createdAt: date(entry.timestamp, "") });
  }
  if (active) throw new Error();
  return { session: meta.id, cwd: meta.cwd, messages };
}

function chatTranscript(
  provider: "cursor" | "antigravity",
  rows: Row[],
  session: string,
  created: string,
): Transcript {
  let cwd = "";
  const messages: Message[] = [];
  for (const entry of rows) {
    const root =
      entry.cwd ??
      (Array.isArray(entry.workspacePaths) && entry.workspacePaths.length === 1
        ? entry.workspacePaths[0]
        : undefined);
    if (typeof root === "string" && path.isAbsolute(root)) {
      if (cwd && cwd !== root) throw new Error();
      cwd = root;
    }
    if (provider === "antigravity") {
      if (entry.status !== "DONE" || typeof entry.content !== "string") continue;
      const role =
        entry.type === "USER_INPUT" && entry.source === "USER_EXPLICIT"
          ? "user"
          : entry.type === "PLANNER_RESPONSE" && entry.source === "MODEL"
            ? "assistant"
            : null;
      if (!role) continue;
      const text =
        role === "user"
          ? /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/u.exec(entry.content)?.[1]?.trim()
          : entry.content;
      if (text?.trim()) messages.push({ role, text, createdAt: date(entry.created_at, created) });
    } else {
      const role = entry.role;
      if (role !== "user" && role !== "assistant") continue;
      const text = visibleText(row(entry.message).content)
        .replace(/^<user_query>([\s\S]*?)<\/user_query>\s*$/u, "$1")
        .trim();
      if (text && text !== "[REDACTED]")
        messages.push({ role, text, createdAt: date(entry.timestamp, created) });
    }
  }
  return { session, cwd, messages };
}

async function parseStoreFile(
  provider: ProjectImportProvider,
  home: string,
  file: string,
  originalCreatedAt?: string,
): Promise<Transcript> {
  const { raw, created: birthtime } = await readFile(home, file);
  // Stores without message dates can rewrite a file atomically on every save.
  // Keep the original fallback date stable across inode changes and restarts.
  const created = originalCreatedAt ?? birthtime;
  if (provider === "pi" || provider === "omp") {
    const { session, data } = piExport(raw, provider === "omp");
    if (!data.model?.trim()) throw new Error();
    return { session, ...data };
  }
  const id = path.basename(file, ".jsonl");
  const rows = raw
    .trim()
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => row(JSON.parse(line)));
  switch (provider) {
    case "codex":
      return codexTranscript(rows);
    case "droid": {
      const header = rows[0];
      if (header?.type !== "session_start" || header.id !== id || header.parentSessionId)
        throw new Error();
      const history = parseFactorySessionHistory(raw, id);
      if (!history.cwd) throw new Error();
      return {
        session: id,
        cwd: history.cwd,
        messages: history.messages.map((m) => ({
          role: m.role,
          text: m.text,
          createdAt: date(m.timestamp, created),
        })),
      };
    }
    case "cursor":
      return chatTranscript(provider, rows, id, created);
    case "antigravity":
      return chatTranscript(provider, rows, file.split(path.sep)[0]!, created);
    case "grok": {
      const dir = path.dirname(file);
      const summary = await readFile(home, path.join(dir, "summary.json"));
      return grokTranscript(rows, row(JSON.parse(summary.raw)), path.basename(dir), created);
    }
    default:
      throw new Error();
  }
}

async function entries(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

// Only enumerate the known layout. In particular, never descend into subagents,
// artifacts or symlinked workspaces.
async function candidates(home: string, provider: ProjectImportProvider, externalId?: string) {
  const files: { file: string; mtime: number }[] = [];
  const add = async (file: string, id: string) => {
    if (externalId !== undefined && id !== externalId && !id.endsWith("_" + externalId)) return;
    const full = path.join(home, file);
    try {
      if ((await realpath(full)) !== full) return;
      const info = await lstat(full);
      if (info.isFile()) files.push({ file, mtime: info.mtimeMs });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  };
  for (const dir of await entries(home)) {
    // The Pi SDK writes directly into an explicitly configured session directory.
    if ((provider === "pi" || provider === "omp") && dir.isFile() && dir.name.endsWith(".jsonl")) {
      await add(dir.name, dir.name.slice(0, -6));
      continue;
    }
    if (!dir.isDirectory()) continue;
    if (provider === "antigravity") {
      await add(path.join(dir.name, ".system_generated", "logs", "transcript.jsonl"), dir.name);
      continue;
    }
    const folder = provider === "cursor" ? path.join(dir.name, "agent-transcripts") : dir.name;
    if (
      provider === "cursor" &&
      !(await lstat(path.join(home, folder)).catch(() => null))?.isDirectory()
    )
      continue;
    for (const entry of await entries(path.join(home, folder))) {
      const child = path.join(folder, entry.name);
      if (provider === "grok" && entry.isDirectory())
        await add(path.join(child, "updates.jsonl"), entry.name);
      else if (provider === "cursor" && entry.isDirectory())
        await add(path.join(child, entry.name + ".jsonl"), entry.name);
      else if (provider !== "grok" && entry.isFile() && entry.name.endsWith(".jsonl"))
        await add(child, entry.name.slice(0, -6));
    }
  }
  return files.toSorted((a, b) => b.mtime - a.mtime || a.file.localeCompare(b.file));
}

export async function discoverLocalTranscripts(input: {
  provider: ProjectImportProvider;
  home: string;
  exportDir: string;
  limit?: number;
  externalId?: string;
  unassignedRoot: string;
}): Promise<NativeProjectImportCatalog> {
  const { provider, home: sourceHome, externalId } = input;
  const limit = input.limit ?? PROJECT_IMPORT_SOURCE_SESSION_LIMIT;
  const sessions: NativeImportSession[] = [];
  let skippedFile: string | undefined;
  let truncated = false;
  if (provider === "opencode") {
    const store = await discoverOpenCodeStore(sourceHome, limit, externalId);
    sessions.push(...store.sessions);
    truncated = store.truncated === true;
  } else {
    const files = await candidates(sourceHome, provider, externalId);
    truncated = files.length > limit;
    for (const { file, mtime } of files.slice(0, limit)) {
      try {
        const data = await parseStoreFile(provider, sourceHome, file);
        if (
          !data.messages.length ||
          !data.session ||
          (externalId !== undefined && data.session !== externalId)
        )
          continue;
        const cwd = data.cwd || input.unassignedRoot;
        if (!path.isAbsolute(cwd) || cwd.includes("\0")) throw new Error();
        const title =
          data.title?.trim() ||
          data.messages
            .find((m) => m.role === "user")
            ?.text.trim()
            .split("\n")[0]
            ?.slice(0, 100) ||
          data.session;
        sessions.push({
          id: data.session,
          cwd,
          title,
          projectId: null,
          archived: false,
          createdAt: data.messages[0]!.createdAt,
          updatedAt: new Date(mtime).toISOString(),
          transcriptFile: file,
          ...(!data.cwd ? { unassigned: true } : {}),
          ...(data.model ? { exportModel: data.model } : {}),
        });
      } catch {
        skippedFile ??= path.basename(file);
      }
    }
  }
  // Continue to recognize previously staged exports without requiring an inbox.
  if (externalId !== undefined && sessions.length) return { sourceHome, projects: [], sessions };
  const exports = await discoverExportProjects(input.exportDir, provider, {
    limit,
    ...(externalId !== undefined ? { externalId } : {}),
  });
  const nativeIds = new Set(sessions.map((s) => s.id));
  for (const session of exports.sessions) {
    if ((externalId === undefined || externalId === session.id) && !nativeIds.has(session.id))
      sessions.push({ ...session, exportDir: input.exportDir });
  }
  skippedFile ??= exports.skippedFile;
  return {
    sourceHome,
    projects: [],
    sessions: sessions.slice(0, limit),
    truncated: truncated || exports.truncated === true || sessions.length > limit,
    ...(skippedFile ? { skippedFile } : {}),
  };
}

export async function readLocalTranscript(input: {
  provider: ProjectImportProvider;
  sourceHome: string;
  sourceCwd: string;
  sourceCreatedAt: string;
  nativeId: string;
  threadId: string;
  transcriptFile: string;
  unassigned?: boolean | undefined;
}) {
  const { provider, sourceHome, sourceCwd, nativeId, threadId, transcriptFile } = input;
  try {
    if (provider === "codex")
      await resolveCodexImportRollout(
        { home: sourceHome, rolloutPath: path.resolve(sourceHome, transcriptFile) },
        nativeId,
      );
    const data =
      provider === "opencode"
        ? await readOpenCodeStore(sourceHome, nativeId)
        : await parseStoreFile(provider, sourceHome, transcriptFile, input.sourceCreatedAt);
    // Only a chat imported without a workspace may omit its folder on reread.
    // A replacement file with the same name must not inherit an old assignment.
    if (data.cwd ? !path.isAbsolute(data.cwd) : !input.unassigned) throw new Error();
    const cwd = data.cwd
      ? await realpath(data.cwd).catch(() => path.normalize(data.cwd))
      : sourceCwd;
    if (data.session !== nativeId || cwd !== sourceCwd || !data.messages.length) throw new Error();
    return transcriptPage(threadId, data);
  } catch {
    throw new Error("Could not read a settled conversation in this folder. Refresh and retry.");
  }
}
