import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { Predicate, Schema } from "effect";
import {
  IsoDateTime,
  MessageId,
  PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
  type ProjectImportProvider,
  type ThreadHandoffImportedMessage,
} from "@synara/contracts";
import type { NativeImportSession, NativeProjectImportCatalog } from "./projectImportTypes";

const filename = /^[a-zA-Z0-9_-]{1,128}$/;
const maxBytes = 4 * 1024 * 1024;
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    cwd: Schema.String,
    title: Schema.String,
    model: Schema.optional(Schema.String),
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.Literals(["user", "assistant"]),
        text: Schema.String,
        createdAt: IsoDateTime,
      }),
    ),
  }),
);

// Only visible text crosses the import boundary. Never carry tool results,
// reasoning, provider metadata or synthetic prompts into another conversation.
export function visibleText(parts: unknown): string {
  if (typeof parts === "string") return parts;
  if (!Array.isArray(parts)) throw new Error();
  return parts
    .filter(Predicate.isObject)
    .filter((p) => p.type === "text" && !p.synthetic && !p.ignored && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

function openCodeExport(input: unknown) {
  if (!Predicate.isObject(input) || !Predicate.isObject(input.info)) return { data: decode(input) };
  const { info, messages } = input;
  const cwd = Predicate.isObject(info.location) ? info.location.directory : info.directory;
  if (
    typeof info.id !== "string" ||
    !info.id ||
    info.id.length > 256 ||
    !Array.isArray(messages) ||
    info.revert ||
    typeof cwd !== "string" ||
    cwd.includes("[redacted:session-directory:")
  )
    throw new Error();
  const rows = [];
  for (const item of messages) {
    if (!Predicate.isObject(item) || item.type === "location-switched") throw new Error();
    // Earlier exports used nested message info and parts.
    const legacy = Predicate.isObject(item.info) ? item.info : undefined;
    const role = legacy ? legacy.role : item.type;
    if (role !== "user" && role !== "assistant") continue;
    if (role === "assistant" && (legacy ?? item).summary === true) continue;
    const time = (legacy ?? item).time;
    if (!Predicate.isObject(time) || typeof time.created !== "number") throw new Error();
    const text = visibleText(legacy ? item.parts : role === "user" ? item.text : item.content);
    if (text.trim()) rows.push({ role, text, createdAt: new Date(time.created).toISOString() });
  }
  return { session: info.id, data: decode({ cwd, title: info.title ?? "", messages: rows }) };
}

export function piExport(source: string, omp = false) {
  const entries = new Map<string, Record<string, unknown>>();
  const [first, ...lines] = source.trim().split("\n");
  const header: unknown = JSON.parse(first!);
  if (
    !Predicate.isObject(header) ||
    header.type !== "session" ||
    (header.version !== 3 && !(omp && header.version === "3")) ||
    header.forkTrigger === "task" ||
    header.forkTrigger === "tan" ||
    header.forkTrigger === "btw" ||
    typeof header.id !== "string" ||
    !header.id ||
    header.id.length > 256
  )
    throw new Error();
  let leaf: Record<string, unknown> | undefined;
  for (const line of lines) {
    const entry: unknown = JSON.parse(line);
    if (
      !Predicate.isObject(entry) ||
      typeof entry.id !== "string" ||
      entries.has(entry.id) ||
      (entry.parentId !== null &&
        (typeof entry.parentId !== "string" || !entries.has(entry.parentId)))
    )
      throw new Error();
    entries.set(entry.id, entry);
    // An off-branch background result must not switch the active conversation.
    if (omp && entry.activeLeafId !== undefined) {
      if (
        entry.activeLeafId !== null &&
        (typeof entry.activeLeafId !== "string" || !entries.has(entry.activeLeafId))
      )
        throw new Error();
      leaf = entry.activeLeafId === null ? undefined : entries.get(entry.activeLeafId);
    } else leaf = entry;
  }
  // Pi JSONL is a tree. Walk back from the active leaf, never across siblings.
  let title: unknown;
  let model: string | undefined;
  const messages = [];
  while (leaf) {
    const entry: Record<string, unknown> = leaf;
    leaf = typeof entry.parentId === "string" ? entries.get(entry.parentId) : undefined;
    if (entry.type === "session_info") title ??= entry.name;
    const msg =
      entry.type === "message" && Predicate.isObject(entry.message) ? entry.message : undefined;
    const selection =
      entry.type === "model_change" && (!omp || !entry.role || entry.role === "default")
        ? entry
        : msg?.role === "assistant"
          ? msg
          : undefined;
    const id = selection?.modelId ?? selection?.model;
    const provider = typeof selection?.provider === "string" ? selection.provider.trim() : "";
    if (typeof id === "string" && id.trim()) {
      if (
        omp &&
        id.includes("/") &&
        (!provider || entry.type === "model_change" || id.startsWith(provider + "/"))
      )
        model ??= id;
      else if (provider) model ??= provider + "/" + id;
    }
    if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
    const text = visibleText(msg.content).replace(
      /<synara_host_context>[\s\S]*?<\/synara_host_context>/gu,
      "",
    );
    if (text.trim()) messages.push({ role: msg.role, text, createdAt: entry.timestamp });
  }
  return {
    session: header.id,
    data: decode({
      cwd: header.cwd,
      title: title ?? header.title ?? "",
      model,
      messages: messages.toReversed(),
    }),
  };
}

// Only read a regular file directly inside the account's export inbox. A lookup
// can be supplied by a remote client even when discovery has never run.
async function readExport(home: string, provider: ProjectImportProvider, id: string) {
  const jsonl = provider === "pi" && id.endsWith(".jsonl");
  if (!filename.test(jsonl ? id.slice(0, -6) : id)) throw new Error("Invalid transcript ID.");
  const file = await open(
    path.join(home, jsonl ? id : id + ".json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error("Expected a transcript of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes);
    const after = await file.stat();
    if (bytesRead !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new Error("Transcript changed during import. Refresh and retry.");
    // Do not include a schema failure or the contents of an export in RPC errors.
    try {
      const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const result = jsonl
        ? piExport(source)
        : provider === "opencode"
          ? openCodeExport(JSON.parse(source))
          : { data: decode(JSON.parse(source)) };
      const { data } = result;
      if (
        !path.isAbsolute(data.cwd) ||
        data.cwd.includes("\0") ||
        !data.messages.length ||
        data.messages.some((message) => !message.text.trim()) ||
        ((provider === "pi" || provider === "omp") && !data.model?.trim())
      )
        throw new Error();
      return { ...data, session: "session" in result ? result.session : undefined };
    } catch {
      throw new Error(
        `Invalid transcript in ${jsonl ? id : id + ".json"}. Check the project import format.`,
      );
    }
  } finally {
    await file.close();
  }
}

export async function discoverExportProjects(
  sourceHome: string,
  provider: ProjectImportProvider,
  options: { limit?: number; externalId?: string },
): Promise<NativeProjectImportCatalog> {
  const sessions: NativeImportSession[] = [];
  const limit = Math.min(
    options.limit ?? PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
    PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
  );
  const ids =
    options.externalId !== undefined
      ? [options.externalId]
      : (
          await readdir(sourceHome, { withFileTypes: true }).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return [];
              throw error;
            },
          )
        )
          .flatMap((entry) => {
            if (!entry.isFile()) return [];
            const { name } = entry;
            if (provider === "pi" && name.endsWith(".jsonl") && filename.test(name.slice(0, -6)))
              return [name];
            return name.endsWith(".json") && filename.test(name.slice(0, -5))
              ? [name.slice(0, -5)]
              : [];
          })
          .toSorted();
  let skippedFile: string | undefined;
  for (const id of ids.slice(0, limit)) {
    if (
      options.externalId !== undefined &&
      !filename.test(provider === "pi" ? id.replace(/\.jsonl$/u, "") : id)
    )
      continue;
    let data;
    try {
      data = await readExport(sourceHome, provider, id);
    } catch (error) {
      if (options.externalId !== undefined) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      skippedFile ??= id.endsWith(".jsonl") ? id : id + ".json";
      continue;
    }
    sessions.push({
      id,
      cwd: data.cwd,
      title: data.title.trim() || id,
      projectId: null,
      archived: false,
      createdAt: data.messages[0]!.createdAt,
      updatedAt: data.messages.at(-1)!.createdAt,
      ...(data.model ? { exportModel: data.model.trim() } : {}),
    });
  }
  return {
    sourceHome,
    projects: [],
    sessions,
    truncated: ids.length > limit,
    ...(skippedFile ? { skippedFile } : {}),
  };
}

export async function readExportHistory(input: {
  sourceHome: string;
  sourceCwd: string;
  provider: ProjectImportProvider;
  nativeId: string;
  threadId: string;
}) {
  const data = await readExport(input.sourceHome, input.provider, input.nativeId);
  if (
    (await realpath(data.cwd).catch(() => path.normalize(data.cwd))) !==
    path.normalize(input.sourceCwd)
  )
    throw new Error("Transcript folder changed. Refresh and retry.");
  return transcriptPage(input.threadId, data);
}

export function transcriptPage(
  threadId: string,
  data: {
    session?: string | undefined;
    messages: readonly { text: string; role: "user" | "assistant"; createdAt: string }[];
  },
) {
  // A replacement session may start with the same greeting. Preserve old
  // portable file IDs but bind provider exports to their own session.
  const identity = data.session ? [threadId, data.session] : [threadId];
  let last = -Infinity;
  const messages = data.messages.map((message, index): ThreadHandoffImportedMessage => {
    last = Math.max(last + 1, Date.parse(message.createdAt));
    const createdAt = new Date(last).toISOString();
    const id = createHash("sha256")
      .update(JSON.stringify([...identity, index]))
      .digest("hex");
    return {
      messageId: MessageId.makeUnsafe(`export-${id}`),
      role: message.role,
      text: message.text,
      createdAt,
      updatedAt: createdAt,
    };
  });
  return { messages, nextCursor: null };
}
