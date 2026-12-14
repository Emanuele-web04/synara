// FILE: antigravityConversationUsage.test.ts
// Purpose: agy's conversation databases become usage and turn records: per response, with
// retries, model names, the workspace and repeated responses counted once. Reading never
// writes into agy's folder, and a database agy is still writing includes its newest rows.
// Layer: server usage reading tests (real SQLite files).

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import {
  antigravityConversationsDirectory,
  antigravityRateModel,
  antigravityUsageModel,
  readAntigravityConversation,
} from "./antigravityConversationUsage";
import { defaultTranscriptRoots, makeTranscriptUsageReader } from "./transcriptUsage";

// ── A protobuf writer for the fields the reader decodes ──────────────────

type ProtoValue = number | string | ProtoMessage;
type ProtoMessage = ReadonlyArray<readonly [field: number, value: ProtoValue]>;

function varint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 128) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return bytes;
}

function encode(message: ProtoMessage): Uint8Array {
  const bytes: number[] = [];
  for (const [field, value] of message) {
    if (typeof value === "number") {
      bytes.push(...varint(field * 8), ...varint(value));
      continue;
    }
    const body = typeof value === "string" ? new TextEncoder().encode(value) : encode(value);
    bytes.push(...varint(field * 8 + 2), ...varint(body.length), ...body);
  }
  return Uint8Array.from(bytes);
}

const at = (iso: string): ProtoMessage => [[1, Date.parse(iso) / 1000]];

/** agy's ModelUsageStats: model ID, uncached input, output, cache read, response ID. */
function usage(input: {
  modelId: number;
  input: number;
  output?: number;
  thinking?: number;
  response?: number;
  cacheRead?: number;
  responseId: string;
}): ProtoMessage {
  return [
    [1, input.modelId],
    [2, input.input],
    ...(input.output === undefined ? [] : [[3, input.output] as const]),
    ...(input.cacheRead === undefined ? [] : [[5, input.cacheRead] as const]),
    ...(input.thinking === undefined ? [] : [[9, input.thinking] as const]),
    ...(input.response === undefined ? [] : [[10, input.response] as const]),
    [11, input.responseId],
  ];
}

interface Step {
  readonly type: number;
  readonly metadata: ProtoMessage;
}

const PROMPT = 14;
const RESPONSE = 15;
const TOOL = 21;
const NEON = 1532;
// Not in the reader's table: only the conversation's generations name it.
const UNLISTED = 9_999;

const STEPS: ReadonlyArray<Step> = [
  { type: PROMPT, metadata: [[8, at("2026-09-30T10:00:00Z")]] },
  {
    type: RESPONSE,
    metadata: [
      [8, at("2026-09-30T10:00:05Z")],
      [9, usage({ modelId: NEON, input: 1_000, output: 100, cacheRead: 4_000, responseId: "r1" })],
    ],
  },
  // agy sometimes lists one response under a second step.
  {
    type: RESPONSE,
    metadata: [
      [8, at("2026-09-30T10:00:05Z")],
      [9, usage({ modelId: NEON, input: 1_000, output: 100, cacheRead: 4_000, responseId: "r1" })],
    ],
  },
  {
    type: TOOL,
    metadata: [
      [8, at("2026-09-30T10:00:20Z")],
      // No output total: thinking and response tokens are.
      [9, usage({ modelId: UNLISTED, input: 200, thinking: 30, response: 20, responseId: "r2" })],
      [28, [[2, usage({ modelId: UNLISTED, input: 50, output: 5, responseId: "r2-retry" })]]],
    ],
  },
];

function writeConversation(
  file: string,
  steps: ReadonlyArray<Step>,
  options: { readonly wal?: boolean } = {},
): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  if (options.wal) database.exec("PRAGMA journal_mode = WAL");
  database.exec(`
    CREATE TABLE steps (idx INTEGER, step_type INTEGER, metadata BLOB);
    CREATE TABLE gen_metadata (idx INTEGER, data BLOB);
    CREATE TABLE trajectory_metadata_blob (data BLOB);
  `);
  const insertStep = database.prepare("INSERT INTO steps VALUES (?, ?, ?)");
  for (const [index, step] of steps.entries()) {
    insertStep.run(index, step.type, encode(step.metadata));
  }
  database.prepare("INSERT INTO gen_metadata VALUES (0, ?)").run(
    encode([
      [
        1,
        [
          [3, UNLISTED],
          [19, "gemini-3.8-flash-n"],
        ],
      ],
    ]),
  );
  database.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(
    encode([
      [1, [[1, "file:///work/app/sub"]]],
      [2, at("2026-09-30T09:59:00Z")],
    ]),
  );
  return database;
}

const roots: string[] = [];
const open: DatabaseSync[] = [];
afterEach(() => {
  for (const database of open.splice(0)) database.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "synara-agy-usage-"));
  roots.push(root);
  return root;
}

const tokensOf = (records: Awaited<ReturnType<typeof readAntigravityConversation>>) =>
  (records ?? []).flatMap((record) =>
    record.kind === "usage"
      ? [
          {
            key: record.dedupeKey,
            model: record.model,
            priceModel: record.priceModel,
            ...record.tokens,
          },
        ]
      : [],
  );

describe("readAntigravityConversation", () => {
  it("reads one record per response, with retries, model names and the workspace", async () => {
    const file = path.join(tempRoot(), "conv-1.db");
    writeConversation(file, STEPS).close();

    const records = await readAntigravityConversation({ path: file, fallbackTimestampMs: 0 });

    expect(records?.filter((record) => record.kind === "turn")).toEqual([
      {
        kind: "turn",
        provider: "antigravity",
        timestampMs: Date.parse("2026-09-30T10:00:00Z"),
        model: "gemini-4-neon",
        cwd: "/work/app/sub",
        dedupeKey: "antigravity-turn:conv-1:0:0",
      },
    ]);
    const counts = { cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };
    expect(tokensOf(records)).toEqual([
      {
        key: "antigravity:r1",
        model: "gemini-4-neon",
        priceModel: "gemini-4-neon",
        inputTokens: 1_000,
        cacheReadTokens: 4_000,
        outputTokens: 100,
        ...counts,
      },
      {
        key: "antigravity:r2",
        model: "gemini-3.8-flash-n",
        priceModel: "gemini-3.8-flash",
        inputTokens: 200,
        cacheReadTokens: 0,
        outputTokens: 50,
        ...counts,
      },
      {
        key: "antigravity:r2-retry",
        model: "gemini-3.8-flash-n",
        priceModel: "gemini-3.8-flash",
        inputTokens: 50,
        cacheReadTokens: 0,
        outputTokens: 5,
        ...counts,
      },
    ]);
  });

  it("attributes older generation-only usage to the corresponding prompt model", async () => {
    const file = path.join(tempRoot(), "conv-generations.db");
    const writer = writeConversation(file, [
      { type: PROMPT, metadata: [[8, at("2026-09-30T10:00:00Z")]] },
      { type: PROMPT, metadata: [[8, at("2026-09-30T10:01:00Z")]] },
    ]);
    const insertGeneration = writer.prepare("INSERT INTO gen_metadata VALUES (?, ?)");
    for (const [index, modelId, time] of [
      [1, NEON, "2026-09-30T10:00:05Z"],
      [2, UNLISTED, "2026-09-30T10:01:05Z"],
    ] as const) {
      insertGeneration.run(
        index,
        encode([
          [
            1,
            [
              [3, modelId],
              [4, usage({ modelId, input: 100, responseId: `generation-${index}` })],
              [9, [[4, at(time)]]],
            ],
          ],
        ]),
      );
    }
    writer.close();

    const records = await readAntigravityConversation({ path: file, fallbackTimestampMs: 0 });
    const usageModels = tokensOf(records).map((record) => record.model);
    expect(new Set(usageModels).size).toBe(2);
    expect(
      records?.filter((record) => record.kind === "turn").map((record) => record.model),
    ).toEqual(usageModels);
  });

  it("reads a database agy closed without creating files in its folder", async () => {
    const directory = tempRoot();
    const file = path.join(directory, "conv-closed.db");
    writeConversation(file, STEPS, { wal: true }).close();
    expect(existsSync(`${file}-wal`)).toBe(false);

    const records = await readAntigravityConversation({ path: file, fallbackTimestampMs: 0 });

    expect(tokensOf(records)).toHaveLength(3);
    expect(existsSync(`${file}-wal`)).toBe(false);
    expect(existsSync(`${file}-shm`)).toBe(false);
  });

  it("includes rows agy has written but not yet moved out of its log", async () => {
    const file = path.join(tempRoot(), "conv-live.db");
    const writer = writeConversation(file, STEPS.slice(0, 2), { wal: true });
    open.push(writer);
    writer.exec("PRAGMA wal_autocheckpoint = 0");
    writer.prepare("INSERT INTO steps VALUES (9, ?, ?)").run(
      RESPONSE,
      encode([
        [8, at("2026-09-30T10:01:00Z")],
        [9, usage({ modelId: NEON, input: 7, output: 3, responseId: "r-new" })],
      ]),
    );
    expect(existsSync(`${file}-wal`)).toBe(true);

    const records = await readAntigravityConversation({ path: file, fallbackTimestampMs: 0 });

    expect(tokensOf(records).map((record) => record.key)).toEqual([
      "antigravity:r1",
      "antigravity:r-new",
    ]);
  });

  it("gives no records for agy's other databases and null for a file it cannot read", async () => {
    const directory = tempRoot();
    const index = path.join(directory, "index.db");
    const database = new DatabaseSync(index);
    database.exec("CREATE TABLE documents (id TEXT)");
    database.close();
    const broken = path.join(directory, "broken.db");
    writeFileSync(broken, "not a database");

    expect(await readAntigravityConversation({ path: index, fallbackTimestampMs: 0 })).toEqual([]);
    expect(await readAntigravityConversation({ path: broken, fallbackTimestampMs: 0 })).toBeNull();
  });
});

describe("antigravityRateModel", () => {
  it("prices effort and routing variants as their model", () => {
    expect(antigravityUsageModel("Gemini 4 Neon")).toBe("gemini-4-neon");
    expect(antigravityRateModel("gemini-4-hydrogen-tiered-high")).toBe("gemini-4-hydrogen");
    expect(antigravityRateModel("gemini-3.8-flash-high")).toBe("gemini-3.8-flash");
    expect(antigravityRateModel("gemini-pro-orchestrator-neon")).toBe("gemini-4-neon");
    expect(antigravityRateModel("gemini-3.1-pro")).toBe("gemini-3.1-pro-preview");
    expect(antigravityRateModel("gemini-3-flash")).toBe("gemini-3-flash-preview");
  });
});

describe("makeTranscriptUsageReader with agy conversations", () => {
  it("reads the user's home and every account home Synara keeps", async () => {
    const root = tempRoot();
    const home = path.join(root, "home");
    const stateDir = path.join(root, "state");
    const accountHome = path.join(stateDir, "provider-homes", "gemini", "instance-6869");
    writeConversation(
      path.join(antigravityConversationsDirectory(home), "conv-a.db"),
      STEPS,
    ).close();
    writeConversation(
      path.join(antigravityConversationsDirectory(accountHome), "conv-b.db"),
      STEPS.slice(0, 2),
    ).close();
    // Prompts without usage: a format this reader does not know.
    writeConversation(
      path.join(antigravityConversationsDirectory(accountHome), "conv-empty.db"),
      STEPS.slice(0, 1),
    ).close();
    const reader = makeTranscriptUsageReader(
      defaultTranscriptRoots(home, stateDir).filter((root) => root.provider === "antigravity"),
    );

    const scan = await reader.scan(0);
    const found = await reader.readAntigravityConversations?.(
      new Set(["conv-b", "conv-empty", "conv-missing"]),
    );

    expect(scan.files.map((records) => tokensOf(records).length).toSorted()).toEqual([0, 1, 3]);
    expect(scan.sessionIds?.toSorted()).toEqual(["conv-a", "conv-b", "conv-empty"]);
    expect([...(found?.keys() ?? [])]).toEqual(["conv-b"]);
    expect(tokensOf(found?.get("conv-b") ?? null).map((record) => record.key)).toEqual([
      "antigravity:r1",
    ]);
  });
});
