// FILE: providerInstanceConfigValues.test.ts
// Purpose: Verifies the typed readers for an instance's opaque launch config.
// Layer: Settings model tests

import { describe, expect, it } from "vitest";

import {
  readConfigBoolean,
  readConfigEnum,
  readConfigString,
  readConfigStringArray,
} from "./providerInstanceConfigValues";

describe("readConfigString", () => {
  it("reads a string value and falls back to empty for anything else", () => {
    expect(readConfigString({ cliAlias: "devin-work" }, "cliAlias")).toBe("devin-work");
    expect(readConfigString({ cliAlias: 42 }, "cliAlias")).toBe("");
    expect(readConfigString({}, "cliAlias")).toBe("");
    expect(readConfigString(null, "cliAlias")).toBe("");
    expect(readConfigString([], "cliAlias")).toBe("");
  });
});

describe("readConfigBoolean", () => {
  it("reads true only for an exact true", () => {
    expect(readConfigBoolean({ sandbox: true }, "sandbox")).toBe(true);
    expect(readConfigBoolean({ sandbox: false }, "sandbox")).toBe(false);
    expect(readConfigBoolean({ sandbox: "true" }, "sandbox")).toBe(false);
    expect(readConfigBoolean({}, "sandbox")).toBe(false);
  });
});

describe("readConfigEnum", () => {
  it("reads a value that is one of the allowed literals", () => {
    expect(readConfigEnum({ execution: "cloud" }, "execution", ["local", "cloud"])).toBe("cloud");
  });

  it("reads undefined for values the schema would reject, so the control shows its default", () => {
    expect(
      readConfigEnum({ execution: "remote" }, "execution", ["local", "cloud"]),
    ).toBeUndefined();
    expect(readConfigEnum({ execution: "" }, "execution", ["local", "cloud"])).toBeUndefined();
    expect(
      readConfigEnum({ execution: undefined }, "execution", ["local", "cloud"]),
    ).toBeUndefined();
    expect(readConfigEnum({}, "execution", ["local", "cloud"])).toBeUndefined();
  });
});

describe("readConfigStringArray", () => {
  it("reads only the string entries of an array value", () => {
    expect(
      readConfigStringArray({ refusalFallback: ["a", 42, "b", null] }, "refusalFallback"),
    ).toEqual(["a", "b"]);
  });

  it("reads an empty list for anything that is not an array", () => {
    expect(readConfigStringArray({ refusalFallback: "a, b" }, "refusalFallback")).toEqual([]);
    expect(readConfigStringArray({}, "refusalFallback")).toEqual([]);
  });
});
