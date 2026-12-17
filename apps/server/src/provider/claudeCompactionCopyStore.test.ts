import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { makeClaudeCompactionCopyStore } from "./claudeCompactionCopyStore.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function lines(...rows: object[]) {
  return rows.map((row) => JSON.stringify(row) + "\n").join("");
}

async function fixture() {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), "claude-copy-")));
  roots.push(cwd);
  const config = path.join(cwd, "account");
  const project = path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(project, { recursive: true });
  const store = makeClaudeCompactionCopyStore({
    cwd,
    env: { CLAUDE_CONFIG_DIR: config, HOME: cwd },
  });
  const sourceId = randomUUID();
  const assistant = randomUUID();
  const user = randomUUID();
  const source = path.join(project, sourceId + ".jsonl");
  const common = {
    cwd,
    timestamp: new Date().toISOString(),
    sessionId: sourceId,
    isSidechain: false,
  };
  const original = lines(
    {
      ...common,
      type: "user",
      uuid: user,
      parentUuid: null,
      message: { role: "user", content: "hello" },
    },
    {
      ...common,
      type: "assistant",
      uuid: assistant,
      parentUuid: user,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        stop_reason: "end_turn",
      },
    },
    {
      ...common,
      type: "attachment",
      uuid: randomUUID(),
      parentUuid: assistant,
      attachment: { type: "prompt_snapshot" },
    },
  );
  await writeFile(source, original);
  async function fork() {
    const id = await store.fork(sourceId, assistant);
    const file = path.join(project, id + ".jsonl");
    const copied = await readFile(file, "utf8");
    const cut = copied
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((row) => row.type === "assistant").uuid;
    const boundary = randomUUID();
    const summary = lines(
      {
        sessionId: id,
        type: "system",
        subtype: "compact_boundary",
        compactMetadata: { trigger: "manual" },
        logicalParentUuid: cut,
        uuid: boundary,
      },
      {
        sessionId: id,
        type: "user",
        isCompactSummary: true,
        parentUuid: boundary,
        uuid: randomUUID(),
        message: { role: "user", content: "Summary" },
      },
      {
        sessionId: id,
        type: "user",
        message: { content: "<command-name>/compact</command-name>" },
      },
    );
    return { id, file, summary, verify: () => store.verify(sourceId, assistant, id) };
  }
  return { store, sourceId, source, assistant, original, fork };
}

it("forks only the finished assistant in the selected account and preserves the source", async () => {
  const { store, sourceId, source, assistant, original, fork } = await fixture();
  await expect(store.fork("../escape", assistant)).rejects.toThrow();
  await expect(store.fork(sourceId, randomUUID())).rejects.toThrow();
  const { id, file, summary, verify } = await fork();
  expect(await verify()).toBe(false);
  await appendFile(file, summary);
  expect(await verify()).toBe(true);
  expect(await verify()).toBe(true);
  expect(await store.verify(sourceId, randomUUID(), id)).toBe(false);
  await store.discard(sourceId);
  await store.discard(id);
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(source, "utf8")).toBe(original);
});

it("refuses an advanced source and cleans only the abandoned fork", async () => {
  const { store, source, sourceId, assistant, fork } = await fixture();
  const { id, file, summary, verify } = await fork();
  await appendFile(file, summary);
  await appendFile(source, lines({ type: "user", message: { content: "more" } }));
  expect(await verify()).toBe(false);
  await expect(store.fork(sourceId, assistant)).rejects.toThrow();
  await store.discard(id);
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["resumed", "edited", "malformed"])("retains a %s copy", async (kind) => {
  const { store, fork } = await fixture();
  const { id, file, summary, verify } = await fork();
  await appendFile(file, summary);
  if (kind === "edited") {
    expect(await verify()).toBe(true);
    await writeFile(file, (await readFile(file, "utf8")).replace("Summary", "Changed"));
  } else
    await appendFile(
      file,
      kind === "resumed" ? lines({ type: "user", message: { content: "continue" } }) : "{",
    );
  expect(await verify()).toBe(false);
  await store.discard(id);
  expect(await readFile(file, "utf8")).toBeTruthy();
});

it("refuses a boundary attached to another branch", async () => {
  const { fork } = await fixture();
  const { file, summary, verify } = await fork();
  await appendFile(
    file,
    summary.replace(/"logicalParentUuid":"[^"]+"/, '"logicalParentUuid":"' + randomUUID() + '"'),
  );
  expect(await verify()).toBe(false);
});

it("only the store which made a fork can discard it", async () => {
  const { store, fork } = await fixture();
  const other = await fixture();
  const { id, file } = await fork();
  await other.store.discard(id);
  expect(await readFile(file, "utf8")).toBeTruthy();
  await store.discard(id);
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
});
