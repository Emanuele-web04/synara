import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { publishCodexImportLineage, stageCodexImportRollout } from "./codexImportRollout.ts";

const ROOT_ID = "01a00000-0000-7000-8000-000000000001";
const MIDDLE_ID = "01a00000-0000-7000-8000-000000000002";
const LEAF_ID = "01a00000-0000-7000-8000-000000000003";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

async function writeRollout(
  home: string,
  threadId: string,
  payload: Record<string, unknown>,
  options: { readonly archived?: boolean; readonly body?: string } = {},
): Promise<string> {
  const directory = options.archived
    ? path.join(home, "archived_sessions")
    : path.join(home, "sessions", "2026", "12", "01");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `rollout-2026-12-01T10-00-00-${threadId}.jsonl`);
  await writeFile(
    file,
    `${JSON.stringify({ type: "session_meta", payload: { id: threadId, ...payload } })}\n${options.body ?? '{"type":"event_msg"}\n'}`,
  );
  return file;
}

async function stage(home: string, rolloutPath: string, threadId: string) {
  const snapshot = await stageCodexImportRollout({ home, rolloutPath }, threadId);
  directories.push(snapshot.home);
  return snapshot;
}

describe("stageCodexImportRollout", () => {
  it("stages a legacy rollout without a lineage, even when it records a fork source", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(home, LEAF_ID, { forked_from_id: ROOT_ID });

    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    expect(snapshot.lineage).toEqual([]);
    expect(await readFile(snapshot.snapshotPath, "utf8")).toBe(await readFile(rolloutPath, "utf8"));
  });

  it("stages a paginated rollout with every rollout it was forked from, oldest first", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    await writeRollout(home, ROOT_ID, { history_mode: "paginated" }, { archived: true });
    await writeRollout(home, MIDDLE_ID, { history_mode: "paginated", forked_from_id: ROOT_ID });
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: MIDDLE_ID,
    });

    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    expect(snapshot.lineage.map((rollout) => rollout.threadId)).toEqual([
      ROOT_ID,
      MIDDLE_ID,
      LEAF_ID,
    ]);
    expect(snapshot.lineage.at(-1)!.snapshotPath).toBe(snapshot.snapshotPath);
    for (const rollout of snapshot.lineage) {
      expect(path.relative(snapshot.home, rollout.snapshotPath)).toBe(
        path.join("sessions", "2026", "12", "01", path.basename(rollout.snapshotPath)),
      );
    }
  });

  it("finds a fork source whose rollout file name has an uppercase UUID", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    await writeRollout(home, ROOT_ID.toUpperCase(), { history_mode: "paginated" });
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: ROOT_ID,
    });

    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    expect(snapshot.lineage.map((rollout) => rollout.threadId)).toEqual([ROOT_ID, LEAF_ID]);
  });

  it("stages a rollout whose own file name has an uppercase UUID", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(home, LEAF_ID.toUpperCase(), {});

    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    expect(snapshot.lineage).toEqual([]);
  });

  it("does not follow the fork source of a legacy ancestor, which holds its history in full", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    await writeRollout(home, MIDDLE_ID, { forked_from_id: ROOT_ID });
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: MIDDLE_ID,
    });

    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    expect(snapshot.lineage.map((rollout) => rollout.threadId)).toEqual([MIDDLE_ID, LEAF_ID]);
  });

  it("refuses a paginated rollout whose fork source is gone", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: ROOT_ID,
    });

    await expect(stageCodexImportRollout({ home, rolloutPath }, LEAF_ID)).rejects.toThrow(
      "forked from is no longer in the account's history",
    );
  });

  it("refuses a fork history that loops", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    await writeRollout(home, ROOT_ID, { history_mode: "paginated", forked_from_id: LEAF_ID });
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: ROOT_ID,
    });

    await expect(stageCodexImportRollout({ home, rolloutPath }, LEAF_ID)).rejects.toThrow(
      "invalid fork history",
    );
  });

  it("refuses a fork history that loops back to the same conversation in a different case", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: LEAF_ID.toUpperCase(),
    });

    await expect(stageCodexImportRollout({ home, rolloutPath }, LEAF_ID)).rejects.toThrow(
      "invalid fork history",
    );
  });
});

describe("publishCodexImportLineage", () => {
  async function paginatedSource(body?: string) {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(
      home,
      LEAF_ID,
      { history_mode: "paginated" },
      body === undefined ? {} : { body },
    );
    return { home, rolloutPath };
  }

  it("copies each staged rollout to the same place in the import store", async () => {
    const { home, rolloutPath } = await paginatedSource();
    const importHome = await temporaryDirectory("codex-import-store-");
    const snapshot = await stage(home, rolloutPath, LEAF_ID);

    await publishCodexImportLineage(snapshot, importHome);

    const published = path.join(importHome, path.relative(home, rolloutPath));
    expect(await readFile(published, "utf8")).toBe(await readFile(rolloutPath, "utf8"));
    expect(await readdir(path.dirname(published))).toEqual([path.basename(published)]);
  });

  it("serializes publication of a shared ancestor without blocking unrelated files", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const importHome = await temporaryDirectory("codex-import-store-");
    const parent = await writeRollout(home, ROOT_ID, { history_mode: "paginated" });
    const child = await writeRollout(home, LEAF_ID, {
      history_mode: "paginated",
      forked_from_id: ROOT_ID,
    });
    const older = await stage(home, child, LEAF_ID);
    await writeFile(parent, '{"turn":2}\n', { flag: "a" });
    const newer = await stage(home, parent, ROOT_ID);
    const unrelated = await stage(
      home,
      await writeRollout(home, MIDDLE_ID, { history_mode: "paginated" }),
      MIDDLE_ID,
    );
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const rename = fs.rename;
    const spy = vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
      paused.resolve();
      await resume.promise;
      await rename(from, to);
    });
    try {
      const first = publishCodexImportLineage(older, importHome);
      await paused.promise;
      const second = publishCodexImportLineage(newer, importHome);
      await publishCodexImportLineage(unrelated, importHome);
      resume.resolve();
      await Promise.all([first, second]);
      expect(await readFile(path.join(importHome, path.relative(home, parent)), "utf8")).toBe(
        await readFile(parent, "utf8"),
      );
    } finally {
      resume.resolve();
      spy.mockRestore();
    }
  });
  it("publishes nothing for a legacy rollout", async () => {
    const home = await temporaryDirectory("codex-import-source-");
    const rolloutPath = await writeRollout(home, LEAF_ID, {});
    const importHome = await temporaryDirectory("codex-import-store-");

    await publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome);

    expect(await readdir(importHome)).toEqual([]);
  });

  it("replaces an earlier snapshot once the conversation has grown", async () => {
    const { home, rolloutPath } = await paginatedSource('{"turn":1}\n');
    const importHome = await temporaryDirectory("codex-import-store-");
    await publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome);
    await writeFile(rolloutPath, '{"turn":2}\n', { flag: "a" });

    await publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome);
    await publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome);

    const published = path.join(importHome, path.relative(home, rolloutPath));
    expect(await readFile(published, "utf8")).toBe(await readFile(rolloutPath, "utf8"));
    expect(await readdir(path.dirname(published))).toEqual([path.basename(published)]);
  });

  it.each([
    ["rewritten", '{"turn":"changed"}\n{"turn":2}\n'],
    ["shortened", ""],
  ])("keeps the earlier snapshot when the conversation was %s", async (_case, body) => {
    const { home, rolloutPath } = await paginatedSource('{"turn":1}\n');
    const importHome = await temporaryDirectory("codex-import-store-");
    await publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome);
    const published = path.join(importHome, path.relative(home, rolloutPath));
    const earlier = await readFile(published, "utf8");
    await writeRollout(home, LEAF_ID, { history_mode: "paginated" }, { body });

    await expect(
      publishCodexImportLineage(await stage(home, rolloutPath, LEAF_ID), importHome),
    ).rejects.toThrow("rewrote this conversation's history");

    expect(await readFile(published, "utf8")).toBe(earlier);
    expect(await readdir(path.dirname(published))).toEqual([path.basename(published)]);
  });
});
