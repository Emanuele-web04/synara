// FILE: DevinPlanFiles.test.ts
// Purpose: Proves plan-path extraction from untrusted session metadata and
//   status-based plan file reading against real temp-directory files.
// Layer: Provider ACP helper tests

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES,
  DEVIN_PLAN_FILE_META_KEY,
  devinPlansDirForHome,
  readDevinPlanFile,
  readDevinPlanFilePathFromSessionMeta,
} from "./DevinPlanFiles.ts";

const VALID_POSIX_PLAN_PATH = "/home/user/.devin/plans/plan-0123456789abcdef.md";

function metaWith(value: unknown): Record<string, unknown> {
  return { [DEVIN_PLAN_FILE_META_KEY]: value };
}

describe("readDevinPlanFilePathFromSessionMeta", () => {
  it("returns undefined when meta is missing or not an object", () => {
    expect(readDevinPlanFilePathFromSessionMeta(undefined)).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(null)).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta("a string")).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(42)).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta([VALID_POSIX_PLAN_PATH])).toBeUndefined();
  });

  it("returns undefined when the key is absent or not a string", () => {
    expect(readDevinPlanFilePathFromSessionMeta({})).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta({ other: "value" })).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(undefined))).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(null))).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(7))).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith({ path: VALID_POSIX_PLAN_PATH })),
    ).toBeUndefined();
  });

  it("returns undefined for empty and whitespace-only values", () => {
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(""))).toBeUndefined();
    expect(readDevinPlanFilePathFromSessionMeta(metaWith("   \n  "))).toBeUndefined();
  });

  it("extracts a valid absolute plan file path", () => {
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(VALID_POSIX_PLAN_PATH))).toBe(
      VALID_POSIX_PLAN_PATH,
    );
  });

  it("trims surrounding whitespace from the reported path", () => {
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(`\n ${VALID_POSIX_PLAN_PATH}\t`))).toBe(
      VALID_POSIX_PLAN_PATH,
    );
  });

  it("accepts plan files under custom home prefixes as long as they sit in a plans directory", () => {
    const custom = "/opt/devin-home/.devin/plans/plan-deadbeefcafe0001.md";
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(custom))).toBe(custom);
    const shallow = "/plans/plan-deadbeefcafe0001.md";
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(shallow))).toBe(shallow);
  });

  it("rejects relative paths", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("plans/plan-0123456789abcdef.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("./plans/plan-0123456789abcdef.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("~/.devin/plans/plan-0123456789abcdef.md")),
    ).toBeUndefined();
  });

  it("rejects paths outside a plans directory", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plan-0123456789abcdef.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(
        metaWith("/home/user/.devin/other/plan-0123456789abcdef.md"),
      ),
    ).toBeUndefined();
  });

  it("treats backslashes as filename characters on POSIX", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/tmp/plans\\plan-abc.md"), {
        platform: "linux",
      }),
    ).toBeUndefined();
  });

  it("rejects basenames that do not match plan-*.md", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/notes.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/xplan-abc.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/plan-abc.txt")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/plan-abc.MD")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/plan-.md")),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith("/home/user/.devin/plans/PLAN-abc.md")),
    ).toBeUndefined();
  });

  it("rejects paths with null bytes", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(
        metaWith("/home/user/.devin/plans/plan-abc\0def0123456.md"),
      ),
    ).toBeUndefined();
  });

  it("rejects paths with dot segments", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(
        metaWith("/home/user/.devin/plans/../plans/plan-0123456789abcdef.md"),
      ),
    ).toBeUndefined();
    expect(
      readDevinPlanFilePathFromSessionMeta(
        metaWith("/home/user/.devin/./plans/plan-0123456789abcdef.md"),
      ),
    ).toBeUndefined();
  });

  it("accepts Windows drive paths on win32 and rejects them on posix", () => {
    const windowsPath = "C:\\Users\\me\\.devin\\plans\\plan-0123456789abcdef.md";
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(windowsPath), { platform: "win32" })).toBe(
      windowsPath,
    );
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith(windowsPath), { platform: "linux" }),
    ).toBeUndefined();
  });

  it("accepts Windows drive paths with forward slashes on win32", () => {
    const windowsPath = "C:/Users/me/.devin/plans/plan-0123456789abcdef.md";
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(windowsPath), { platform: "win32" })).toBe(
      windowsPath,
    );
  });

  it("accepts UNC paths on win32", () => {
    const uncPath = "\\\\server\\share\\.devin\\plans\\plan-0123456789abcdef.md";
    expect(readDevinPlanFilePathFromSessionMeta(metaWith(uncPath), { platform: "win32" })).toBe(
      uncPath,
    );
  });

  it("treats forward-slash rooted paths as absolute on win32 too", () => {
    expect(
      readDevinPlanFilePathFromSessionMeta(metaWith(VALID_POSIX_PLAN_PATH), { platform: "win32" }),
    ).toBe(VALID_POSIX_PLAN_PATH);
  });
});

describe("devinPlansDirForHome", () => {
  it("joins the home directory with .devin/plans", () => {
    expect(devinPlansDirForHome("/home/user")).toBe(join("/home/user", ".devin", "plans"));
  });

  it("defaults to the current user's home directory", () => {
    expect(devinPlansDirForHome()).toBe(join(homedir(), ".devin", "plans"));
  });
});

describe("readDevinPlanFile", () => {
  let tempDir: string;
  let plansDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "synara-devin-plan-files-"));
    plansDir = join(tempDir, ".devin", "plans");
    mkdirSync(plansDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function planPath(name = "plan-0123456789abcdef.md"): string {
    return join(plansDir, name);
  }

  function writePlan(content: string | Buffer, name?: string): string {
    const filePath = planPath(name);
    writeFileSync(filePath, content);
    return filePath;
  }

  const read = (filePath: string, options?: Parameters<typeof readDevinPlanFile>[1]) =>
    Effect.runPromise(readDevinPlanFile(filePath, options));

  it("reads a valid plan file with trimmed markdown and metadata", async () => {
    const filePath = writePlan("\n# Plan\n\n- step one\n- step two\n\n");
    const result = await read(filePath);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.planMarkdown).toBe("# Plan\n\n- step one\n- step two");
    expect(result.filePath).toBe(filePath);
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect(result.mtimeMs).toBeGreaterThan(0);
  });

  it("preserves interior newlines and whitespace exactly", async () => {
    const content = "# Plan\n\n\n1. indented\n    code block\n\n- trailing spaces   \n";
    const filePath = writePlan(content);
    const result = await read(filePath);
    expect(result).toMatchObject({
      status: "ok",
      planMarkdown: content.trim(),
    });
  });

  it("preserves unicode content", async () => {
    const filePath = writePlan("# Plan 雪\n\n- emoji 🚀\n- accents café\n");
    const result = await read(filePath);
    expect(result).toMatchObject({
      status: "ok",
      planMarkdown: "# Plan 雪\n\n- emoji 🚀\n- accents café",
    });
  });

  it("reports missing for a nonexistent plan file", async () => {
    const filePath = planPath();
    const result = await read(filePath);
    expect(result).toEqual({ status: "missing", filePath });
  });

  it("reports invalid-path, not missing, for a nonexistent path outside a plans directory", async () => {
    // The plans/ confinement must reject before any stat/realpath I/O, so a
    // caller cannot probe whether arbitrary non-plans paths exist.
    const filePath = join(tempDir, "elsewhere", "plan-nonexistent.md");
    const result = await read(filePath);
    expect(result).toEqual({ status: "invalid-path", filePath });
  });

  it("reports invalid-path for an existing file outside a plans directory", async () => {
    const elsewhere = join(tempDir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    const filePath = join(elsewhere, "plan-existing.md");
    writeFileSync(filePath, "# Plan\n");
    const result = await read(filePath);
    expect(result).toEqual({ status: "invalid-path", filePath });
  });

  it("reports missing when a path component is not a directory", async () => {
    const blocker = join(tempDir, "blocker");
    writeFileSync(blocker, "not a directory");
    const filePath = join(blocker, "plans", "plan-0123456789abcdef.md");
    // The basename and shape are valid; the path simply cannot resolve.
    const result = await read(filePath);
    expect(result).toEqual({ status: "missing", filePath });
  });

  it("reports empty for a zero-byte file", async () => {
    const filePath = writePlan("");
    const result = await read(filePath);
    expect(result).toEqual({ status: "empty", filePath });
  });

  it("reports empty for a whitespace-only file", async () => {
    const filePath = writePlan("  \n\t\n   \n");
    const result = await read(filePath);
    expect(result).toEqual({ status: "empty", filePath });
  });

  it("reports unreadable when the plan path is a directory", async () => {
    const directoryPath = planPath();
    mkdirSync(directoryPath);
    const result = await read(directoryPath);
    expect(result).toEqual({ status: "unreadable", filePath: directoryPath });
  });

  it("reports unreadable for a permission-denied file", async () => {
    if (process.platform === "win32") return;
    if (typeof process.getuid === "function" && process.getuid() === 0) return;
    const filePath = writePlan("# Plan\n");
    chmodSync(filePath, 0o000);
    try {
      const result = await read(filePath);
      expect(result).toMatchObject({ status: "unreadable", filePath, errorCode: "EACCES" });
    } finally {
      chmodSync(filePath, 0o644);
    }
  });

  it("reports too-large when the file exceeds a custom byte cap", async () => {
    const filePath = writePlan("x".repeat(64));
    const result = await read(filePath, { maxBytes: 16 });
    expect(result).toEqual({ status: "too-large", filePath, sizeBytes: 64 });
  });

  it("accepts a file exactly at the byte cap", async () => {
    const filePath = writePlan("x".repeat(32));
    const result = await read(filePath, { maxBytes: 32 });
    expect(result.status).toBe("ok");
  });

  it("measures the cap in bytes, not characters", async () => {
    // 9 four-byte characters = 36 bytes, over a 32-byte cap despite fewer chars.
    const filePath = writePlan("🚀".repeat(9));
    const result = await read(filePath, { maxBytes: 32 });
    expect(result.status).toBe("too-large");
    // 10 three-byte characters = 30 bytes, within the same byte cap.
    const filePathWithin = writePlan("雪".repeat(10), "plan-aaaabbbbccccdddd.md");
    const resultWithin = await read(filePathWithin, { maxBytes: 32 });
    expect(resultWithin.status).toBe("ok");
  });

  it("enforces the default cap for files larger than 512 KB", async () => {
    const oversized = Buffer.alloc(DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES + 1, 0x78);
    const filePath = writePlan(oversized);
    const result = await read(filePath);
    expect(result).toEqual({
      status: "too-large",
      filePath,
      sizeBytes: DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES + 1,
    });
  });

  it("falls back to the default cap for non-positive maxBytes", async () => {
    const filePath = writePlan("# small\n");
    const result = await read(filePath, { maxBytes: 0 });
    expect(result.status).toBe("ok");
  });

  it("reports invalid-path for relative paths", async () => {
    const result = await read("plans/plan-0123456789abcdef.md");
    expect(result.status).toBe("invalid-path");
  });

  it("reports invalid-path for non-plan basenames even when the file exists", async () => {
    const filePath = writePlan("# secret\n", "notes.md");
    const result = await read(filePath);
    expect(result).toEqual({ status: "invalid-path", filePath });
  });

  it("reports invalid-path for paths with null bytes", async () => {
    const result = await read(`${planPath().slice(0, -3)}\0.md`);
    expect(result.status).toBe("invalid-path");
  });

  it("reports invalid-path for empty input", async () => {
    const result = await read("");
    expect(result.status).toBe("invalid-path");
  });

  it("reports invalid-path for Windows paths on posix platforms", async () => {
    const windowsPath = "C:\\Users\\me\\.devin\\plans\\plan-0123456789abcdef.md";
    const result = await read(windowsPath, { platform: "linux" });
    expect(result).toEqual({ status: "invalid-path", filePath: windowsPath });
  });

  it("rejects plans outside a plans directory even when the shape is otherwise valid", async () => {
    // Reads are confined at the I/O boundary, not only at meta extraction: the
    // canonicalized target must live in a plans directory, or a provider-influenced
    // path becomes a host-file read primitive.
    const looseDir = join(tempDir, "elsewhere");
    mkdirSync(looseDir);
    const filePath = join(looseDir, "plan-0123456789abcdef.md");
    writeFileSync(filePath, "# loose plan\n");
    const result = await read(filePath);
    expect(result.status).toBe("invalid-path");
  });

  it("rejects a symlink escape whose target leaves the plans directory", async () => {
    const escapeDir = join(tempDir, "elsewhere");
    mkdirSync(escapeDir);
    const targetPath = join(escapeDir, "plan-0123456789abcdef.md");
    writeFileSync(targetPath, "# escaped secret\n");
    const linkDir = join(tempDir, "plans");
    mkdirSync(linkDir, { recursive: true });
    const linkPath = join(linkDir, "plan-aaaaaaaaaaaaaaaa.md");
    symlinkSync(targetPath, linkPath);
    const result = await read(linkPath);
    expect(result.status).toBe("invalid-path");
  });

  it("round-trips a path produced by meta extraction", async () => {
    const filePath = writePlan("# round trip\n\n- done\n");
    const extracted = readDevinPlanFilePathFromSessionMeta(metaWith(filePath));
    expect(extracted).toBe(filePath);
    const result = await read(extracted!);
    expect(result).toMatchObject({ status: "ok", planMarkdown: "# round trip\n\n- done" });
  });
});
