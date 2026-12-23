import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  finalizeLocale,
  hashMessages,
  isValidTranslation,
  planLocale,
  readLocale,
  sourceMessages,
  writeLocale,
} from "./i18n-translate";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

const english = {
  common: {
    open: "Open {{name}}",
    files_one: "{{count}} file",
    files_other: "{{count}} files",
    chats_one: "Close chat",
    chats_other: "Close {{count}} chats",
    storage_other: "Other",
  },
};
const ids = (locale: string) => sourceMessages(english, locale).map(({ id }) => id);

describe("plural forms", () => {
  it("asks for the forms each language uses and leaves unpaired suffixes alone", () => {
    expect(ids("ja")).toEqual([
      "common:open",
      "common:files_other",
      "common:chats_other",
      "common:storage_other",
    ]);
    expect(ids("ru").filter((id) => id.includes("files"))).toEqual([
      "common:files_one",
      "common:files_few",
      "common:files_many",
      "common:files_other",
    ]);
  });

  it("writes a singular that also covers 21 from the English form with a number", () => {
    const one = (locale: string) =>
      sourceMessages(english, locale).find(({ id }) => id === "common:chats_one")?.text;
    expect(one("ru")).toBe("Close {{count}} chats");
    expect(one("it")).toBe("Close chat");
  });

  it("copies the Romance form for millions instead of translating it", () => {
    const sources = sourceMessages(english, "it");
    const { pending } = planLocale(sources, {}, {});
    expect(pending.map(({ id }) => id)).not.toContain("common:files_many");
    expect(finalizeLocale(sources, { "common:files_other": "{{count}} file" })).toEqual({
      "common:files_many": "{{count}} file",
      "common:files_other": "{{count}} file",
    });
  });
});

describe("incremental translation", () => {
  it("keeps current translations and retranslates changed, missing and broken ones", () => {
    const sources = sourceMessages(english, "ja");
    const current = {
      "common:open": "{{name}}を開く",
      "common:files_other": "ファイル",
      "common:chats_other": "{{count}}件を閉じる",
      "common:removed": "削除済み",
    };
    const hashes = { ...hashMessages(english), "common:chats_other": "outdated" };
    const { kept, pending } = planLocale(sources, current, hashes);
    expect(kept).toEqual({ "common:open": "{{name}}を開く" });
    expect(pending.map(({ id }) => id)).toEqual([
      "common:files_other",
      "common:chats_other",
      "common:storage_other",
    ]);
  });

  it("rejects replies that lose a placeholder, slot or product name", () => {
    expect(
      isValidTranslation("Run <code>{{command}}</code>", "Esegui <code>{{command}}</code>"),
    ).toBe(true);
    for (const reply of ["Esegui {{command}}", "Esegui <code>comando</code>", "", 4, undefined])
      expect(isValidTranslation("Run <code>{{command}}</code>", reply)).toBe(false);
    expect(isValidTranslation("Open in Codex", "Apri in Codice")).toBe(false);
  });

  it("round-trips a language through its web and native files", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "synara-i18n-translate-"));
    directories.push(directory);
    const messages = { "common:open": "Apri {{name}}", "desktop:quit": "Esci" };
    expect(readLocale(directory, "it")).toEqual({});
    writeLocale(directory, "it", messages);
    expect(readLocale(directory, "it")).toEqual(messages);
  });
});
