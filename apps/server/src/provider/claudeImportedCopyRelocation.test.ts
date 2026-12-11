// A Claude import copy that continues with another account moves into that
// account's store under the same project folder name; the original never moves.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { relocateClaudeImportedCopy } from "./claudeImportedCopyRelocation.ts";

const PROJECT_FOLDER = "-Users-someone-project";

let root: string;
let sourceStore: string;
let destinationStore: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-claude-relocation-")));
  sourceStore = path.join(root, "account-a", ".claude");
  destinationStore = path.join(root, "account-b", ".claude");
  mkdirSync(path.join(sourceStore, "projects", PROJECT_FOLDER), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function checksum(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function writeSession(store: string, sessionId: string, text: string): string {
  const directory = path.join(store, "projects", PROJECT_FOLDER);
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${sessionId}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ sessionId, type: "user", text })}\n`);
  return file;
}

describe("relocateClaudeImportedCopy", () => {
  it("moves only the copy and its sidecar into the destination store, keeping the folder name", async () => {
    const originalId = randomUUID();
    const copyId = randomUUID();
    const original = writeSession(sourceStore, originalId, "original");
    const originalSum = checksum(original);
    const copy = writeSession(sourceStore, copyId, "copy");
    const copySum = checksum(copy);
    const sidecar = path.join(sourceStore, "projects", PROJECT_FOLDER, copyId, "tool-results");
    mkdirSync(sidecar, { recursive: true });
    writeFileSync(path.join(sidecar, "result.txt"), "tool output");

    const result = await relocateClaudeImportedCopy({
      sessionId: copyId,
      fromConfigDir: sourceStore,
      toConfigDir: destinationStore,
    });

    expect(result).toEqual({ moved: true });
    const moved = path.join(destinationStore, "projects", PROJECT_FOLDER, `${copyId}.jsonl`);
    expect(checksum(moved)).toBe(copySum);
    expect(
      readFileSync(
        path.join(
          destinationStore,
          "projects",
          PROJECT_FOLDER,
          copyId,
          "tool-results",
          "result.txt",
        ),
        "utf8",
      ),
    ).toBe("tool output");
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(path.join(sourceStore, "projects", PROJECT_FOLDER, copyId))).toBe(false);
    expect(checksum(original)).toBe(originalSum);
    expect(
      existsSync(path.join(destinationStore, "projects", PROJECT_FOLDER, `${originalId}.jsonl`)),
    ).toBe(false);

    // A retry after the move finished changes nothing.
    await expect(
      relocateClaudeImportedCopy({
        sessionId: copyId,
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).resolves.toEqual({ moved: false });
    expect(checksum(moved)).toBe(copySum);
    expect(checksum(original)).toBe(originalSum);
  });

  it("finishes a move interrupted after the destination copy was written", async () => {
    const copyId = randomUUID();
    const copy = writeSession(sourceStore, copyId, "copy");
    const copySum = checksum(copy);
    const written = writeSession(destinationStore, copyId, "copy");

    await relocateClaudeImportedCopy({
      sessionId: copyId,
      fromConfigDir: sourceStore,
      toConfigDir: destinationStore,
    });

    expect(existsSync(copy)).toBe(false);
    expect(checksum(written)).toBe(copySum);
  });

  it("finishes a move whose removal of the sidecar stopped partway", async () => {
    const copyId = randomUUID();
    const copy = writeSession(sourceStore, copyId, "copy");
    const copySum = checksum(copy);
    // The verified sidecar reached the destination; removing it from the source
    // deleted one of its two files before stopping.
    const movedSidecar = path.join(destinationStore, "projects", PROJECT_FOLDER, copyId);
    mkdirSync(path.join(movedSidecar, "subagents"), { recursive: true });
    writeFileSync(path.join(movedSidecar, "subagents", "a.jsonl"), "a\n");
    writeFileSync(path.join(movedSidecar, "subagents", "b.jsonl"), "b\n");
    const leftSidecar = path.join(sourceStore, "projects", PROJECT_FOLDER, copyId);
    mkdirSync(path.join(leftSidecar, "subagents"), { recursive: true });
    writeFileSync(path.join(leftSidecar, "subagents", "b.jsonl"), "b\n");

    await expect(
      relocateClaudeImportedCopy({
        sessionId: copyId,
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).resolves.toEqual({ moved: true });

    expect(existsSync(leftSidecar)).toBe(false);
    expect(existsSync(copy)).toBe(false);
    expect(readFileSync(path.join(movedSidecar, "subagents", "a.jsonl"), "utf8")).toBe("a\n");
    expect(
      checksum(path.join(destinationStore, "projects", PROJECT_FOLDER, `${copyId}.jsonl`)),
    ).toBe(copySum);
  });

  it("removes nothing when the source sidecar holds a file the destination lacks", async () => {
    const copyId = randomUUID();
    const copy = writeSession(sourceStore, copyId, "copy");
    const movedSidecar = path.join(destinationStore, "projects", PROJECT_FOLDER, copyId);
    mkdirSync(movedSidecar, { recursive: true });
    writeFileSync(path.join(movedSidecar, "a.jsonl"), "a\n");
    const leftSidecar = path.join(sourceStore, "projects", PROJECT_FOLDER, copyId);
    mkdirSync(leftSidecar, { recursive: true });
    writeFileSync(path.join(leftSidecar, "a.jsonl"), "a\n");
    writeFileSync(path.join(leftSidecar, "extra.jsonl"), "extra\n");

    await expect(
      relocateClaudeImportedCopy({
        sessionId: copyId,
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).rejects.toThrow(/different version/);
    expect(readFileSync(path.join(leftSidecar, "extra.jsonl"), "utf8")).toBe("extra\n");
    expect(existsSync(copy)).toBe(true);
  });

  it("removes nothing when the two stores hold different versions of the copy", async () => {
    const copyId = randomUUID();
    const copy = writeSession(sourceStore, copyId, "copy");
    const other = writeSession(destinationStore, copyId, "different");

    await expect(
      relocateClaudeImportedCopy({
        sessionId: copyId,
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).rejects.toThrow(/different version/);
    expect(readFileSync(copy, "utf8")).toContain('"copy"');
    expect(readFileSync(other, "utf8")).toContain('"different"');
  });

  it("leaves a copy alone when both store paths reach the same folder", async () => {
    const copyId = randomUUID();
    const copy = writeSession(sourceStore, copyId, "copy");
    const alias = path.join(root, "alias", ".claude");
    mkdirSync(path.dirname(alias), { recursive: true });
    symlinkSync(sourceStore, alias, process.platform === "win32" ? "junction" : "dir");

    await expect(
      relocateClaudeImportedCopy({
        sessionId: copyId,
        fromConfigDir: sourceStore,
        toConfigDir: alias,
      }),
    ).resolves.toEqual({ moved: false });
    expect(existsSync(copy)).toBe(true);
  });

  it("refuses a session ID that is not a plain UUID", async () => {
    await expect(
      relocateClaudeImportedCopy({
        sessionId: "../escape",
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).rejects.toThrow(/invalid session ID/);
    expect(existsSync(destinationStore)).toBe(false);
  });

  it("fails when the copy is in neither store", async () => {
    await expect(
      relocateClaudeImportedCopy({
        sessionId: randomUUID(),
        fromConfigDir: sourceStore,
        toConfigDir: destinationStore,
      }),
    ).rejects.toThrow(/could not be found/);
  });
});
