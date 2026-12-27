import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DesktopPointedThing } from "@synara/contracts";

import { parsePointedMessage, QuickChatPointer } from "./quickChatPointer";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

class FakeHelper extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stdin = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((signal: NodeJS.Signals = "SIGTERM") => {
    this.signalCode = signal;
    this.emit("close", null, signal);
    return true;
  });

  point(fields: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify({ type: "pointed", id: "pick-1", ...fields })}\n`);
  }
}

describe("parsePointedMessage", () => {
  it("keeps web and file addresses and drops anything else other apps call a link", () => {
    const parse = (linkUrl: string) =>
      parsePointedMessage(JSON.stringify({ type: "pointed", id: "a", linkUrl }), new Date())
        ?.linkUrl;
    expect(parse("https://github.com/acme/app/pull/398")).toBe(
      "https://github.com/acme/app/pull/398",
    );
    expect(parse("file:///Users/me/notes.md")).toBe("file:///Users/me/notes.md");
    expect(parse("javascript:alert(1)")).toBeNull();
    expect(parse("not an address")).toBeNull();
    expect(parse(`https://a.b/${"x".repeat(3_000)}`)).toBeNull();
  });

  it("refuses lines that are not a pick", () => {
    for (const line of ["", "{", "null", '{"type":"ready"}', '{"type":"pointed"}']) {
      expect(parsePointedMessage(line, new Date())).toBeNull();
    }
  });
});

describe("QuickChatPointer", () => {
  let directory: string;
  let outside: string;
  let helper: FakeHelper;
  let pointer: QuickChatPointer;
  let pointed: DesktopPointedThing[];
  const spawn = vi.fn();

  beforeEach(() => {
    const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "quick-chat-pointer-"));
    directory = Path.join(root, "captures");
    outside = Path.join(root, "private.png");
    FS.mkdirSync(directory);
    helper = new FakeHelper();
    pointed = [];
    spawn.mockReset().mockReturnValue(helper);
    pointer = new QuickChatPointer({
      available: true,
      helperPath: "/helper",
      captureDirectory: directory,
      onPointed: (thing) => pointed.push(thing),
      spawn: spawn as unknown as typeof ChildProcess.spawn,
    });
  });

  afterEach(() => {
    pointer.setActive(false);
    FS.rmSync(Path.dirname(directory), { recursive: true, force: true });
  });

  it("hands over the pick with its picture and leaves no file behind", async () => {
    const path = Path.join(directory, "pick-1.png");
    FS.writeFileSync(Path.join(directory, "left-behind.png"), PNG);
    pointer.setActive(true);
    expect(FS.existsSync(directory)).toBe(false);
    FS.mkdirSync(directory);
    FS.writeFileSync(path, PNG);
    helper.point({
      path,
      name: "pick-1.png",
      adds: true,
      text: "Maya: can someone look?",
      linkUrl: "https://acme.slack.com/archives/C2/p1",
    });
    await vi.waitFor(() => expect(pointed).toHaveLength(1));
    expect(pointed[0]).toMatchObject({
      adds: true,
      text: "Maya: can someone look?",
      linkUrl: "https://acme.slack.com/archives/C2/p1",
      image: { name: "pick-1.png", bytes: new Uint8Array(PNG) },
    });
    expect(FS.existsSync(path)).toBe(false);
  });

  it("never reads or deletes a file outside its own directory, and still hands over the words", async () => {
    FS.writeFileSync(outside, PNG);
    pointer.setActive(true);
    helper.point({ path: outside, name: "private.png", text: "words" });
    await vi.waitFor(() => expect(pointed).toHaveLength(1));
    expect(pointed[0]).toMatchObject({ image: null, text: "words" });
    expect(FS.existsSync(outside)).toBe(true);
  });

  it("tells the helper which apps are private and passes nothing else along", () => {
    pointer.setActive(true, ["com.1password.1password", "--output-dir", "", 7]);
    expect(spawn.mock.calls[0]?.[1]).toEqual([
      "--point",
      "--output-dir",
      directory,
      "--private-bundle-id",
      "com.1password.1password",
    ]);
  });

  it("starts every helper in the last good look, on one line", () => {
    const written = () => String(helper.stdin.read() ?? "");
    pointer.setLook({ name: "Scout\ntake", color: "#e2725b", privateLabel: "Private" });
    pointer.setLook({ name: "Scout", color: "red", privateLabel: "Private" });
    pointer.setActive(true);
    const [line, rest] = written().split("\n");
    expect(rest).toBe("");
    expect(JSON.parse(line!.slice("look ".length))).toMatchObject({
      color: "#e2725b",
      privateLabel: "Private",
    });
    pointer.setLook({ name: "Penny", color: "#3aa76d", privateLabel: "Private" });
    expect(written()).toContain('"name":"Penny"');
  });

  it("runs one helper, and a pick that arrives after it stopped goes nowhere", async () => {
    pointer.setActive(true);
    pointer.setActive(true);
    expect(spawn).toHaveBeenCalledOnce();
    pointer.setActive(false);
    expect(helper.kill).toHaveBeenCalled();
    helper.point({ text: "too late" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pointed).toHaveLength(0);
  });
});
