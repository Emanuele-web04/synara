import { assert, describe, it } from "@effect/vitest";

import { selectPtyAdapterRuntime } from "./runtimeSelection";

describe("selectPtyAdapterRuntime", () => {
  it("uses node-pty when Bun runs on Windows", () => {
    assert.equal(
      selectPtyAdapterRuntime({
        platform: "win32",
        runtime: "bun",
      }),
      "node",
    );
  });
});
