import { describe, expect, it } from "vitest";

import { buildMemoryNotesExtractionPrompt } from "../git/textGenerationShared.ts";

import {
  MEMORY_CAPTURE_BATCH_MAX,
  MEMORY_CAPTURE_LOOKBACK_MS,
  MEMORY_CAPTURE_QUIET_MS,
  acceptCapturedNotes,
  captureNoteBody,
  pendingCaptureMessages,
  planMemoryCapture,
  type CaptureMessage,
} from "./memoryCapture.ts";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const message = (id: string, text: string, msAgo = 60_000): CaptureMessage => ({
  id,
  text,
  createdAt: at(msAgo),
});

describe("pendingCaptureMessages", () => {
  it("returns the messages after the cursor, oldest first", () => {
    const messages = [
      message("m3", "third", 1_000),
      message("m1", "first", 3_000),
      message("m2", "second", 2_000),
    ];
    expect(
      pendingCaptureMessages({
        messages,
        cursor: { messageId: "m1", createdAt: at(3_000) },
        nowMs: NOW,
      }).map((entry) => entry.id),
    ).toEqual(["m2", "m3"]);
  });

  it("orders messages of the same instant by id, so the cursor never skips or repeats one", () => {
    const messages = [message("b", "two", 1_000), message("a", "one", 1_000)];
    const pending = pendingCaptureMessages({
      messages,
      cursor: { messageId: "a", createdAt: at(1_000) },
      nowMs: NOW,
    });
    expect(pending.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("without a cursor, leaves history older than the lookback alone", () => {
    const messages = [
      message("old", "from last week", MEMORY_CAPTURE_LOOKBACK_MS + 1),
      message("new", "from today", 1_000),
      message("blank", "   ", 500),
    ];
    expect(
      pendingCaptureMessages({ messages, cursor: null, nowMs: NOW }).map((entry) => entry.id),
    ).toEqual(["new"]);
  });
});

describe("planMemoryCapture", () => {
  const pending = (count: number) =>
    Array.from({ length: count }, (_, index) => message(`m${index}`, `text ${index}`, 10_000));

  it("reviews a single explicit standing preference after quiet, never based on a question or secret", () => {
    const plan = (text: string, turnRunning = false) =>
      planMemoryCapture({
        pending: [message("m1", text)],
        lastActivityMs: NOW - MEMORY_CAPTURE_QUIET_MS,
        nowMs: NOW,
        turnRunning,
      }).kind;
    expect(plan("Ricorda per le prossime review di mostrarmi i test")).toBe("review");
    expect(plan("I prefer concise reviews")).toBe("review");
    expect(plan("Remember that tests come first", true)).toBe("wait");
    expect(plan("Ricorda che password: example")).toBe("wait");
    expect(plan("What do you remember about me?")).toBe("wait");
  });

  it("waits while fewer than 3 ordinary messages are new", () => {
    expect(
      planMemoryCapture({ pending: pending(2), lastActivityMs: 0, turnRunning: false, nowMs: NOW }),
    ).toEqual({ kind: "wait" });
  });

  it("reviews 3 messages only once the chat has been quiet for 2 minutes", () => {
    const base = { pending: pending(3), turnRunning: false, nowMs: NOW };
    expect(planMemoryCapture({ ...base, lastActivityMs: NOW - 60_000 }).kind).toBe("wait");
    expect(planMemoryCapture({ ...base, lastActivityMs: NOW - MEMORY_CAPTURE_QUIET_MS }).kind).toBe(
      "review",
    );
    expect(
      planMemoryCapture({
        ...base,
        lastActivityMs: NOW - MEMORY_CAPTURE_QUIET_MS,
        turnRunning: true,
      }).kind,
    ).toBe("wait");
  });

  it("reviews at 6 messages even while the chat is busy", () => {
    expect(
      planMemoryCapture({ pending: pending(6), lastActivityMs: NOW, turnRunning: true, nowMs: NOW })
        .kind,
    ).toBe("review");
  });

  it("reads at most a batch, oldest first, and moves the cursor to its last message", () => {
    const plan = planMemoryCapture({
      pending: pending(MEMORY_CAPTURE_BATCH_MAX + 5),
      lastActivityMs: 0,
      turnRunning: false,
      nowMs: NOW,
    });
    expect(plan.kind).toBe("review");
    if (plan.kind !== "review") return;
    expect(plan.batch).toHaveLength(MEMORY_CAPTURE_BATCH_MAX);
    expect(plan.cursor.messageId).toBe(`m${MEMORY_CAPTURE_BATCH_MAX - 1}`);
  });
  it("keeps long messages the prompt has no room for out of the batch and behind the cursor", () => {
    const long = Array.from({ length: MEMORY_CAPTURE_BATCH_MAX }, (_, index) =>
      message(
        `m${String(index).padStart(2, "0")}`,
        `${index} ${"x".repeat(2_500)}`,
        60_000 - index,
      ),
    );
    const plan = planMemoryCapture({
      pending: long,
      lastActivityMs: 0,
      turnRunning: false,
      nowMs: NOW,
    });
    expect(plan.kind).toBe("review");
    if (plan.kind !== "review") return;
    expect(plan.batch.length).toBeGreaterThan(0);
    expect(plan.batch.length).toBeLessThan(MEMORY_CAPTURE_BATCH_MAX);
    expect(plan.cursor.messageId).toBe(plan.batch.at(-1)!.id);
    // The model sees every message of the batch.
    const { prompt } = buildMemoryNotesExtractionPrompt({
      messages: plan.batch.map((entry) => entry.text),
      memoryIndex: "",
    });
    for (const [index, entry] of plan.batch.entries()) {
      expect(prompt).toContain(`[${index + 1}] ${entry.text.slice(0, 1_000)}`);
    }
    // The next review starts with the first message left out.
    expect(pendingCaptureMessages({ messages: long, cursor: plan.cursor, nowMs: NOW })[0]?.id).toBe(
      long[plan.batch.length]!.id,
    );
  });

  it("clips a very long message instead of leaving it out, so the cursor always moves", () => {
    const huge = ["a", "b", "c"].map((id) => message(id, `${id} ${"y".repeat(50_000)}`));
    const plan = planMemoryCapture({
      pending: huge,
      lastActivityMs: 0,
      turnRunning: false,
      nowMs: NOW,
    });
    expect(plan.kind).toBe("review");
    if (plan.kind !== "review") return;
    expect(plan.batch.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(plan.cursor.messageId).toBe("c");
  });
});

describe("acceptCapturedNotes", () => {
  const messages = [
    message("m1", "Please fix the header. Also, we always release on Tuesdays."),
    message("m2", "I prefer “small PRs” with one change each — easier to review."),
  ];

  it("keeps notes that quote the user word for word, whatever the case or quote marks", () => {
    expect(
      acceptCapturedNotes({
        candidates: [
          {
            title: "Release day",
            note: "Releases go out on Tuesdays.",
            quote: "We always release on Tuesdays",
          },
          { title: "PR size", note: "The user wants small PRs.", quote: 'prefer "small PRs"' },
        ],
        messages,
        memoryIndex: "# Memory\n",
      }),
    ).toEqual([
      {
        title: "Release day",
        note: "Releases go out on Tuesdays.",
        quote: "We always release on Tuesdays",
      },
      { title: "PR size", note: "The user wants small PRs.", quote: 'prefer "small PRs"' },
    ]);
  });

  it("drops a note whose quote the user never wrote, or that quotes too little", () => {
    expect(
      acceptCapturedNotes({
        candidates: [
          { title: "Made up", note: "The user loves tabs.", quote: "I love tabs" },
          { title: "Too short", note: "Something.", quote: "fix" },
          { title: "No quote", note: "Releases on Tuesdays." },
        ],
        messages,
        memoryIndex: "",
      }),
    ).toEqual([]);
  });

  it("keeps a note written in a non-Latin script, and still drops its repeat", () => {
    const native = [message("m1", "每次提交之前都必须运行测试。")];
    const candidate = {
      title: "测试",
      note: "每次提交之前都必须运行测试。",
      quote: "每次提交之前都必须运行测试",
    };
    expect(
      acceptCapturedNotes({ candidates: [candidate], messages: native, memoryIndex: "" }).map(
        (note) => note.note,
      ),
    ).toEqual(["每次提交之前都必须运行测试。"]);
    expect(
      acceptCapturedNotes({
        candidates: [candidate],
        messages: native,
        memoryIndex: "- [测试](note.md) — 每次提交之前都必须运行测试",
      }),
    ).toEqual([]);
  });

  it("drops what the memory index already says and repeats within one review", () => {
    expect(
      acceptCapturedNotes({
        candidates: [
          {
            title: "Release day",
            note: "Releases go out on Tuesdays.",
            quote: "we always release on Tuesdays",
          },
          { title: "PR size", note: "Small PRs, one change each.", quote: "small PRs" },
          { title: "PR size again", note: "Keep PRs small.", quote: "small PRs" },
        ],
        messages,
        memoryIndex:
          "# Memory\n- [Release day](memory/2026-12-01-release-day.md) — Releases go out on Tuesdays.\n",
      }),
    ).toEqual([{ title: "PR size", note: "Small PRs, one change each.", quote: "small PRs" }]);
  });

  it("never keeps something that looks like a credential", () => {
    const withKey = [message("m1", "Use the key sk-live_abcdefgh12345678 for staging.")];
    expect(
      acceptCapturedNotes({
        candidates: [
          {
            title: "Staging key",
            note: "Staging uses sk-live_abcdefgh12345678.",
            quote: "Use the key sk-live_abcdefgh12345678",
          },
        ],
        messages: withKey,
        memoryIndex: "",
      }),
    ).toEqual([]);
  });

  it("drops a candidate whose title carries a credential, even with a harmless note and quote", () => {
    expect(
      acceptCapturedNotes({
        candidates: [
          {
            title: "Key sk-live_abcdefgh12345678",
            note: "Releases go out on Tuesdays.",
            quote: "we always release on Tuesdays",
          },
        ],
        messages,
        memoryIndex: "",
      }),
    ).toEqual([]);
  });

  it("flattens and caps what it keeps, and saves at most 5 notes", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      title: `Rule ${index}\nwith a break`,
      note: `Rule number ${index} applies.\nAlways.`,
      quote: `Please fix the header`,
    }));
    const kept = acceptCapturedNotes({ candidates: many, messages, memoryIndex: "" });
    // One quote backs one note.
    expect(kept).toHaveLength(1);
    expect(kept[0]).toEqual({
      title: "Rule 0 with a break",
      note: "Rule number 0 applies. Always.",
      quote: "Please fix the header",
    });
    const rules = Array.from({ length: 8 }, (_, index) =>
      message(`r${index}`, `Convention ${index}: always run step ${index} before a commit.`),
    );
    const distinct = acceptCapturedNotes({
      candidates: rules.map((rule, index) => ({
        title: `Rule ${index}`,
        note: `Step ${index} runs before every commit, convention ${index}.`,
        quote: rule.text,
      })),
      messages: rules,
      memoryIndex: "",
    });
    expect(distinct.map((note) => note.title)).toEqual([
      "Rule 0",
      "Rule 1",
      "Rule 2",
      "Rule 3",
      "Rule 4",
    ]);
  });

  it("writes the note with the user's own words under it", () => {
    expect(captureNoteBody("Releases go out on Tuesdays.", "we release on Tuesdays")).toBe(
      'Releases go out on Tuesdays.\n\nIn the user\'s words: "we release on Tuesdays"',
    );
  });
});
