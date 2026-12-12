import { assert, describe, it } from "@effect/vitest";
import { afterEach, vi } from "vitest";

import { CODE_MODE_DISABLED_ENV, isServerCodeModeEnabled } from "./codeModeGate.ts";

describe("code mode kill switch", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is on when the host sets nothing, so today's behaviour is the default", () => {
    assert.isTrue(isServerCodeModeEnabled());
  });

  it("is off for the value the deployment sets", () => {
    vi.stubEnv(CODE_MODE_DISABLED_ENV, "1");
    assert.isFalse(isServerCodeModeEnabled());
  });

  it("stays on for any other value, so a stray variable cannot disable it by accident", () => {
    for (const value of ["0", "", "false", "no"]) {
      vi.stubEnv(CODE_MODE_DISABLED_ENV, value);
      assert.isTrue(isServerCodeModeEnabled(), value);
    }
  });
});
