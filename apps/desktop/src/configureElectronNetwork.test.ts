// FILE: configureElectronNetwork.test.ts
// Purpose: Guards parity between configureDesktopElectronNetwork and betterwright/electron.
// Layer: Desktop unit test

import * as FS from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { configureDesktopElectronNetwork } from "./configureElectronNetwork";

const require = createRequire(import.meta.url);

describe("configureDesktopElectronNetwork", () => {
  it("appends the exact Chromium switches expected by betterwright/electron", () => {
    const source = FS.readFileSync(require.resolve("betterwright/electron"), "utf8");
    const fnMatch = source.match(
      /export function configureElectronNetwork\(\)\s*\{([\s\S]*?)\n\}/u,
    );
    expect(fnMatch).not.toBeNull();
    const expected: Array<readonly [string, string | undefined]> = [];
    for (const match of fnMatch![1]!.matchAll(
      /appendSwitch\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?\s*\)/gu,
    )) {
      expected.push([match[1]!, match[2]]);
    }
    expect(expected.length).toBeGreaterThan(0);

    const actual: Array<readonly [string, string | undefined]> = [];
    configureDesktopElectronNetwork(
      {
        appendSwitch: (name: string, value?: string) => {
          actual.push([name, value]);
        },
      } as Parameters<typeof configureDesktopElectronNetwork>[0],
      false,
    );

    expect(actual).toEqual(expected);
  });

  it("throws if called after app.ready", () => {
    expect(() =>
      configureDesktopElectronNetwork(
        { appendSwitch: vi.fn() } as unknown as Parameters<
          typeof configureDesktopElectronNetwork
        >[0],
        true,
      ),
    ).toThrow("Configure the browser network before app.ready.");
  });
});
