// FILE: providerUsageSnapshot.test.ts
// Purpose: Verifies provider usage scans stay bounded for large local archives.
// Layer: Server provider usage tests

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  loadLocalProviderUsageLines,
  readClaudeUsageSamples,
  readCodexSessionSummary,
  readRecentClaudeUsageSamples,
  resumeProviderUsageScans,
  stopProviderUsageScans,
} from "./providerUsageSnapshot";

const tempDirs: string[] = [];

function tokenCountLine(timestamp: string, totalTokens: number, note?: string): string {
  return JSON.stringify({
    timestamp,
    ...(note ? { note } : {}),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { total_tokens: totalTokens } },
      rate_limits: {
        primary: { used_percent: 25, window_minutes: 300 },
      },
    },
  });
}

async function makeSessionFile(contents: string, name = "rollout.jsonl"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-provider-usage-"));
  tempDirs.push(dir);
  const file = path.join(dir, name);
  await fs.writeFile(file, contents);
  return file;
}

async function makeCodexArchive(first: Date, contents: string) {
  const homePath = await fs.mkdtemp(path.join(os.tmpdir(), "synara-codex-usage-"));
  tempDirs.push(homePath);
  const dayDir = path.join(
    homePath,
    "sessions",
    String(first.getFullYear()),
    String(first.getMonth() + 1).padStart(2, "0"),
    String(first.getDate()).padStart(2, "0"),
  );
  await fs.mkdir(dayDir, { recursive: true });
  const file = path.join(dayDir, "one-session.jsonl");
  await fs.writeFile(file, contents);
  return { homePath, file };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("readCodexSessionSummary", () => {
  it("reads the latest token count from the file tail without readFile", async () => {
    const file = await makeSessionFile(
      [
        tokenCountLine("2026-08-13T10:00:00.000Z", 100),
        JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } }),
        tokenCountLine("2026-08-14T10:00:00.000Z", 250),
        "not-json",
      ].join("\n"),
    );
    const probe = await fs.open(file, "r");
    const handlePrototype: Pick<typeof probe, "read"> = Object.getPrototypeOf(probe);
    await probe.close();
    const read = vi.spyOn(handlePrototype, "read");
    const readFile = vi.spyOn(fs, "readFile");

    await expect(readCodexSessionSummary(file)).resolves.toEqual({
      timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
      totalTokens: 250,
      limits: [{ window: "5h", usedPercent: 25, windowDurationMins: 300 }],
    });
    expect(readFile).not.toHaveBeenCalled();
    const positionalReadCalls = read.mock.calls as unknown as readonly (readonly [
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number | null,
    ])[];
    expect(positionalReadCalls.every(([, , length]) => length <= 64 * 1024)).toBe(true);
  });

  it("parses a CRLF token record split across read chunks", async () => {
    const tokenLine = tokenCountLine("2026-08-14T10:00:00.000Z", 250, "café 🧠");
    const trailingLength = 64 * 1024 - Math.floor(Buffer.byteLength(tokenLine) / 2) - 2;
    const file = await makeSessionFile(`ignored\r\n${tokenLine}\r\n${"x".repeat(trailingLength)}`);

    await expect(readCodexSessionSummary(file)).resolves.toMatchObject({
      timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
      totalTokens: 250,
    });
  });

  it("skips an oversized trailing record without retaining it in memory", async () => {
    const file = await makeSessionFile(
      `${tokenCountLine("2026-08-14T10:00:00.000Z", 250)}\n${"x".repeat(2 * 1024 * 1024)}`,
    );

    await expect(readCodexSessionSummary(file)).resolves.toMatchObject({
      timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
      totalTokens: 250,
    });
  });
});

describe("Codex archive usage windows", () => {
  it("attributes only the increments in each window and skips rate-limit-only and future records", async () => {
    const nowMs = Date.now();
    const at = (hoursAgo: number) => new Date(nowMs - hoursAgo * 3_600_000);
    const first = at(240);
    const { homePath } = await makeCodexArchive(
      first,
      [
        tokenCountLine(first.toISOString(), 100),
        tokenCountLine(at(48).toISOString(), 140),
        JSON.stringify({
          type: "event_msg",
          timestamp: at(1).toISOString(),
          payload: { type: "token_count", rate_limits: { primary: { used_percent: 25 } } },
        }),
        tokenCountLine(at(0.5).toISOString(), 180),
        tokenCountLine(at(-1).toISOString(), 999),
      ].join("\n"),
    );

    const lines = await loadLocalProviderUsageLines({
      provider: "codex",
      homeDir: homePath,
      homePath,
    });
    expect(lines.map(({ label, value }) => ({ label, value }))).toEqual([
      { label: "24h", value: "40 tokens" },
      { label: "7d", value: "80 tokens" },
      { label: "30d", value: "180 tokens" },
    ]);
  });

  it("counts only proven increments when the scan budget excludes earlier records", async () => {
    const now = Date.now();
    const first = new Date(now - 3_600_000);
    const { homePath, file } = await makeCodexArchive(
      first,
      tokenCountLine(first.toISOString(), 5),
    );
    const handle = await fs.open(file, "r+");
    try {
      await handle.write(
        `\n${tokenCountLine(new Date(now - 20_000).toISOString(), 900)}\n${tokenCountLine(new Date(now - 10_000).toISOString(), 950)}`,
        64 * 1024 * 1024 + 1,
      );
    } finally {
      await handle.close();
    }

    const lines = await loadLocalProviderUsageLines({
      provider: "codex",
      homeDir: homePath,
      homePath,
    });
    expect(lines.map(({ value }) => value)).toEqual(["50 tokens", "50 tokens", "50 tokens"]);
  });

  it("uses the selected environment's Codex archive and scopes the cache to the selected root", async () => {
    const first = new Date(Date.now() - 60_000);
    const ambient = await makeCodexArchive(first, tokenCountLine(first.toISOString(), 42));
    const selected = await makeCodexArchive(first, tokenCountLine(first.toISOString(), 73));
    const input = { provider: "codex", homeDir: ambient.homePath } as const;

    vi.stubEnv("CODEX_HOME", ambient.homePath);
    try {
      expect((await loadLocalProviderUsageLines(input))[0]?.value).toBe("42 tokens");
      expect(
        (
          await loadLocalProviderUsageLines({
            ...input,
            env: { CODEX_HOME: selected.homePath },
          })
        )[0]?.value,
      ).toBe("73 tokens");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses the aggregate scan budget left over by smaller Codex archives", async () => {
    const first = new Date(Date.now() - 60_000);
    const tokenCount = tokenCountLine(first.toISOString(), 50);
    const { homePath, file } = await makeCodexArchive(first, `${tokenCount}\n`);
    const handle = await fs.open(file, "r+");
    try {
      // The first count is beyond an equal one-third share of the aggregate
      // budget, but all three files together are still well inside it.
      await handle.write(`\n${tokenCount}\n`, 43 * 1024 * 1024);
    } finally {
      await handle.close();
    }
    for (const name of ["small-1.jsonl", "small-2.jsonl"]) {
      await fs.writeFile(
        path.join(path.dirname(file), name),
        tokenCountLine(first.toISOString(), 1),
      );
    }

    const lines = await loadLocalProviderUsageLines({
      provider: "codex",
      homeDir: homePath,
      homePath,
    });
    expect(lines.map(({ value }) => value)).toEqual(["52 tokens", "52 tokens", "52 tokens"]);
  });
});

function assistantLine(input: {
  timestamp: string;
  totalTokens: number;
  sessionId?: string;
  messageId?: string;
}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: input.timestamp,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    message: {
      ...(input.messageId ? { id: input.messageId } : {}),
      model: "claude-opus-4-5",
      usage: { input_tokens: input.totalTokens, output_tokens: 0 },
    },
  });
}

describe("readClaudeUsageSamples", () => {
  it("reads samples from the transcript stream without readFile", async () => {
    // A record carrying no session or message id falls back to its line number, so the
    // blank line has to keep its place in the count for that key to stay stable.
    const file = await makeSessionFile(
      [
        JSON.stringify({ type: "user", timestamp: "2026-08-14T09:00:00.000Z" }),
        "",
        assistantLine({ timestamp: "2026-08-14T10:00:00.000Z", totalTokens: 40 }),
        assistantLine({
          timestamp: "2026-08-14T11:00:00.000Z",
          totalTokens: 60,
          sessionId: "session-a",
          messageId: "message-a",
        }),
        "not-json",
      ].join("\n"),
      "transcript.jsonl",
    );
    const readFile = vi.spyOn(fs, "readFile");

    await expect(readClaudeUsageSamples(file)).resolves.toEqual([
      {
        sessionId: `${file}:2`,
        timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
        totalTokens: 40,
        model: "claude-opus-4-5",
      },
      {
        sessionId: "session-a",
        timestampMs: Date.parse("2026-08-14T11:00:00.000Z"),
        totalTokens: 60,
        model: "claude-opus-4-5",
      },
    ]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("parses only the records that carry a usage key", async () => {
    const file = await makeSessionFile(
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-08-14T09:00:00.000Z",
          message: { content: "x".repeat(64 * 1024) },
        }),
        assistantLine({ timestamp: "2026-08-14T10:00:00.000Z", totalTokens: 40 }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-08-14T10:30:00.000Z",
          toolUseResult: { usage: { input_tokens: 5, output_tokens: 7 } },
        }),
      ].join("\n"),
      "transcript.jsonl",
    );
    const parse = vi.spyOn(JSON, "parse");

    await expect(readClaudeUsageSamples(file)).resolves.toEqual([
      {
        sessionId: `${file}:1`,
        timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
        totalTokens: 40,
        model: "claude-opus-4-5",
      },
      {
        sessionId: `${file}:2`,
        timestampMs: Date.parse("2026-08-14T10:30:00.000Z"),
        totalTokens: 12,
        model: null,
      },
    ]);
    // The 64 KiB prompt record has no usage key, so it is never decoded or parsed.
    const transcriptParses = parse.mock.calls.filter(
      ([text]) => typeof text === "string" && text.includes("2026-08-14T"),
    );
    expect(transcriptParses).toHaveLength(2);
  });

  it("parses records that span reads of the shared read buffer", async () => {
    // The first record ends just before the 64 KiB read boundary, so each assistant
    // record that follows starts in one read and ends in the next.
    const filler = JSON.stringify({ type: "user", message: { content: "" } });
    const first = filler.replace('""', `"${"x".repeat(65_500 - filler.length)}"`);
    const assistant = (index: number) =>
      assistantLine({
        timestamp: "2026-08-14T10:00:00.000Z",
        totalTokens: 10 + index,
        sessionId: "session-a",
        messageId: `message-${index}`,
      });
    const records = [first, ...Array.from({ length: 800 }, (_, index) => assistant(index))];
    const file = await makeSessionFile(records.join("\n"), "transcript.jsonl");

    const samples = await readClaudeUsageSamples(file);
    expect(samples).toHaveLength(800);
    expect(samples.map((sample) => sample.totalTokens)).toEqual(
      Array.from({ length: 800 }, (_, index) => 10 + index),
    );
  });

  it("returns no samples for a missing transcript", async () => {
    const file = await makeSessionFile("", "transcript.jsonl");

    await expect(readClaudeUsageSamples(`${file}.absent`)).resolves.toEqual([]);
  });

  it("skips an oversized record and resumes at the next line", async () => {
    const oversizedAssistantLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-08-14T10:30:00.000Z",
      message: {
        model: "claude-opus-4-5",
        content: "x".repeat(2 * 1024 * 1024),
        usage: { input_tokens: 50, output_tokens: 0 },
      },
    });
    const file = await makeSessionFile(
      [
        assistantLine({ timestamp: "2026-08-14T10:00:00.000Z", totalTokens: 40 }),
        oversizedAssistantLine,
        assistantLine({ timestamp: "2026-08-14T11:00:00.000Z", totalTokens: 60 }),
      ].join("\n"),
      "transcript.jsonl",
    );

    await expect(readClaudeUsageSamples(file)).resolves.toEqual([
      {
        sessionId: `${file}:0`,
        timestampMs: Date.parse("2026-08-14T10:00:00.000Z"),
        totalTokens: 40,
        model: "claude-opus-4-5",
      },
      {
        sessionId: `${file}:2`,
        timestampMs: Date.parse("2026-08-14T11:00:00.000Z"),
        totalTokens: 60,
        model: "claude-opus-4-5",
      },
    ]);
  });
});

const recentIso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();

async function makeProjectsRoot(): Promise<{ root: string; projectDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "synara-claude-projects-"));
  tempDirs.push(root);
  const projectDir = path.join(root, "project-a");
  await fs.mkdir(projectDir);
  return { root, projectDir };
}

function line(hoursAgo: number, totalTokens: number, messageId: string): string {
  return `${assistantLine({
    timestamp: recentIso(hoursAgo),
    totalTokens,
    sessionId: "session-a",
    messageId,
  })}\n`;
}

function totalTokens(samples: ReadonlyArray<{ totalTokens: number }>): number {
  return samples.reduce((total, sample) => total + sample.totalTokens, 0);
}

// Bumps mtime past filesystem timestamp granularity so a rewrite is always observable.
async function touchLater(file: string): Promise<void> {
  const later = new Date(Date.now() + 5_000);
  await fs.utimes(file, later, later);
}

describe("readRecentClaudeUsageSamples", () => {
  it("does not reopen unchanged transcripts on a later pass", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    await fs.writeFile(path.join(projectDir, "a.jsonl"), line(2, 40, "m1") + line(1, 60, "m2"));
    await fs.writeFile(path.join(projectDir, "b.jsonl"), line(3, 5, "m3"));

    const first = await readRecentClaudeUsageSamples(root);
    expect(totalTokens(first)).toBe(105);

    const open = vi.spyOn(fs, "open");
    const second = await readRecentClaudeUsageSamples(root);
    expect(open).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it("stops a cancelled read without caching its partial result", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    // Several read chunks, so the scan has more to read after the cancel.
    const records = Array.from({ length: 2_000 }, (_, index) => line(2, 1, `m${index}`)).join("");
    await fs.writeFile(path.join(projectDir, "a.jsonl"), records);
    const controller = new AbortController();
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      controller.abort();
      return handle;
    });

    await expect(
      readRecentClaudeUsageSamples(root, Date.now(), controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });

    // A scan that ran to the end would have cached the transcript; this one stopped.
    vi.restoreAllMocks();
    const reopen = vi.spyOn(fs, "open");
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(2_000);
    expect(reopen).toHaveBeenCalledTimes(1);
  });

  it("keeps deduping appended records across the verified cache boundary", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    const file = path.join(projectDir, "a.jsonl");
    const prefix = line(2, 40, "m1");
    await fs.writeFile(file, prefix);
    await readRecentClaudeUsageSamples(root);

    // The repeated m1 record is the SDK writing another content block of the same message.
    await fs.appendFile(file, line(2, 40, "m1") + line(1, 60, "m2"));
    await touchLater(file);
    const samples = await readRecentClaudeUsageSamples(root);
    expect(samples.map((sample) => sample.totalTokens)).toEqual([40, 60]);
  });

  it("reparses a transcript that was truncated or replaced", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    const file = path.join(projectDir, "a.jsonl");
    await fs.writeFile(file, line(3, 40, "m1") + line(2, 60, "m2"));
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(100);

    await fs.writeFile(file, line(1, 7, "m3"));
    await touchLater(file);
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(7);

    // A larger file whose first record keeps its length: only the new inode reveals the rewrite.
    const replacement = path.join(projectDir, "replacement.tmp");
    await fs.writeFile(replacement, line(1, 9, "m4") + line(1, 11, "m5"));
    await fs.rename(replacement, file);
    await touchLater(file);
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(20);
  });

  it("reparses an in-place rewrite that grows past the previous newline", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    const file = path.join(projectDir, "a.jsonl");
    await fs.writeFile(file, line(2, 100, "m1"));
    const original = await fs.stat(file);
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(100);

    await fs.writeFile(file, line(2, 200, "m1") + line(1, 20, "m2"));
    await touchLater(file);
    expect((await fs.stat(file)).ino).toBe(original.ino);
    expect((await readRecentClaudeUsageSamples(root)).map((sample) => sample.totalTokens)).toEqual([
      200, 20,
    ]);
  });

  it("defers a partial trailing record until its newline arrives", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    const file = path.join(projectDir, "a.jsonl");
    const pending = line(1, 60, "m2");
    const splitAt = Math.floor(pending.length / 2);
    await fs.writeFile(file, line(2, 40, "m1") + pending.slice(0, splitAt));
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(40);

    await fs.appendFile(file, pending.slice(splitAt));
    await touchLater(file);
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(100);
  });

  it("skips transcripts last written more than 30 days ago without opening them", async () => {
    const { root, projectDir } = await makeProjectsRoot();
    const stale = path.join(projectDir, "stale.jsonl");
    await fs.writeFile(stale, line(24 * 40, 500, "old"));
    const staleTime = new Date(Date.now() - 31 * 24 * 3_600_000);
    await fs.utimes(stale, staleTime, staleTime);
    await fs.writeFile(path.join(projectDir, "fresh.jsonl"), line(1, 5, "new"));

    const open = vi.spyOn(fs, "open");
    expect(totalTokens(await readRecentClaudeUsageSamples(root))).toBe(5);
    expect(open.mock.calls.map(([file]) => path.basename(String(file)))).toEqual(["fresh.jsonl"]);
  });
});

describe("usage reads around server shutdown", () => {
  afterEach(() => {
    resumeProviderUsageScans();
    vi.unstubAllEnvs();
  });

  it("refuses a read that arrives after shutdown and reads again once a server starts", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-usage-shutdown-"));
    tempDirs.push(homeDir);
    const projectDir = path.join(homeDir, ".claude", "projects", "project-a");
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, "a.jsonl"), line(2, 7, "m1"));

    stopProviderUsageScans();
    const open = vi.spyOn(fs, "open");
    const readdir = vi.spyOn(fs, "readdir");
    expect(await loadLocalProviderUsageLines({ provider: "claudeAgent", homeDir })).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    expect(readdir).not.toHaveBeenCalled();

    // Nothing was cached for the refused read, so a restarted server reads the archive.
    resumeProviderUsageScans();
    const lines = await loadLocalProviderUsageLines({ provider: "claudeAgent", homeDir });
    expect(lines.length).toBeGreaterThan(0);
    expect(open).toHaveBeenCalled();
  });

  it("stops an in-flight Codex archive scan before reading a chunk and skips its result", async () => {
    const first = new Date(Date.now() - 60_000);
    const { homePath, file } = await makeCodexArchive(
      first,
      tokenCountLine(first.toISOString(), 7),
    );
    const input = { provider: "codex", homeDir: homePath, homePath } as const;
    const probe = await fs.open(file, "r");
    const handlePrototype: Pick<typeof probe, "read"> = Object.getPrototypeOf(probe);
    await probe.close();
    const read = vi.spyOn(handlePrototype, "read");
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      stopProviderUsageScans();
      return handle;
    });

    expect(await loadLocalProviderUsageLines(input)).toEqual([]);
    expect(read).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    resumeProviderUsageScans();
    expect((await loadLocalProviderUsageLines(input))[0]?.value).toBe("7 tokens");
  });
});
