import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { Schema } from "effect";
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

// Only read a regular file directly inside the account's export inbox. A lookup
// can be supplied by a remote client even when discovery has never run.
async function readExport(home: string, provider: ProjectImportProvider, id: string) {
  if (!filename.test(id)) throw new Error("Invalid transcript ID.");
  const file = await open(
    path.join(home, id + ".json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error("Expected a transcript of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size)
      throw new Error("Transcript changed during import. Refresh and retry.");
    // Do not include a schema failure or the contents of an export in RPC errors.
    try {
      const data = decode(JSON.parse(bytes.toString("utf8")));
      if (
        !path.isAbsolute(data.cwd) ||
        data.cwd.includes("\0") ||
        !data.messages.length ||
        data.messages.some((message) => !message.text.trim()) ||
        ((provider === "pi" || provider === "omp") && !data.model?.trim())
      )
        throw new Error();
      return data;
    } catch {
      throw new Error(`Invalid transcript in ${id}.json. Check the project import format.`);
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
          .filter(
            (entry) =>
              entry.isFile() &&
              entry.name.endsWith(".json") &&
              filename.test(entry.name.slice(0, -5)),
          )
          .map((entry) => entry.name.slice(0, -5))
          .toSorted();
  for (const id of ids.slice(0, limit)) {
    const data = await readExport(sourceHome, provider, id);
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
  return { sourceHome, projects: [], sessions, truncated: ids.length > limit };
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
  let last = -Infinity;
  const messages = data.messages.map((message, index): ThreadHandoffImportedMessage => {
    last = Math.max(last + 1, Date.parse(message.createdAt));
    const createdAt = new Date(last).toISOString();
    const id = createHash("sha256")
      .update(JSON.stringify([input.threadId, index]))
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
