// Account stores on different file systems: the copy is copied, flushed and
// verified in the destination before it leaves the source store.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { relocateClaudeImportedCopy } from "./claudeImportedCopyRelocation.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
}));

const PROJECT_FOLDER = "-Users-someone-project";

let root: string;
let sourceStore: string;
let destinationStore: string;
let renameSpy: { readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } };

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-claude-relocation-xdev-")));
  sourceStore = path.join(root, "account-a", ".claude");
  destinationStore = path.join(root, "account-b", ".claude");
  const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
  // Every rename out of the source store crosses a file system boundary.
  renameSpy = vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
    if (String(from).startsWith(sourceStore)) {
      throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    }
    return actual.rename(from, to);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function checksum(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

it("copies, verifies and only then removes the copy from the source store", async () => {
  const copyId = randomUUID();
  const directory = path.join(sourceStore, "projects", PROJECT_FOLDER);
  mkdirSync(path.join(directory, copyId, "subagents"), { recursive: true });
  const copy = path.join(directory, `${copyId}.jsonl`);
  writeFileSync(copy, `${JSON.stringify({ sessionId: copyId, type: "user" })}\n`);
  writeFileSync(path.join(directory, copyId, "subagents", "agent.jsonl"), "{}\n");
  const original = path.join(directory, `${randomUUID()}.jsonl`);
  writeFileSync(original, "{}\n");
  const copySum = checksum(copy);
  const originalSum = checksum(original);

  await expect(
    relocateClaudeImportedCopy({
      sessionId: copyId,
      fromConfigDir: sourceStore,
      toConfigDir: destinationStore,
    }),
  ).resolves.toEqual({ moved: true });

  // Each entry took the copy-and-verify path: a rename refused, then a verified temporary renamed.
  const renames = renameSpy.mock.calls.map(([from]) => String(from));
  expect(renames.filter((from) => from.startsWith(sourceStore))).toHaveLength(2);
  expect(renames.filter((from) => from.endsWith(".tmp"))).toHaveLength(2);
  const target = path.join(destinationStore, "projects", PROJECT_FOLDER);
  expect(checksum(path.join(target, `${copyId}.jsonl`))).toBe(copySum);
  expect(readFileSync(path.join(target, copyId, "subagents", "agent.jsonl"), "utf8")).toBe("{}\n");
  expect(existsSync(copy)).toBe(false);
  expect(existsSync(path.join(directory, copyId))).toBe(false);
  expect(checksum(original)).toBe(originalSum);
  // No temporary entries are left behind in the destination folder.
  expect((await fsPromises.readdir(target)).toSorted()).toEqual(
    [copyId, `${copyId}.jsonl`].toSorted(),
  );
});
