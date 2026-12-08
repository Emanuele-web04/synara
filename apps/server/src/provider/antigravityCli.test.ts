import { describe, expect, it } from "vitest";

import {
  parseAntigravityModelLines,
  readAntigravityAuthState,
  readAntigravityModelsProbe,
} from "./antigravityCli";

// The three outputs below were captured from `agy` 1.5.25 running with a fresh
// HOME, so the probe's classifier is tested against what the CLI really prints.
const SIGNED_OUT_MODELS = {
  stdout: "",
  stderr:
    "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n",
  code: 1,
};

const SIGNED_IN_MODELS = {
  stdout:
    "gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-3-8-flash-low\tGemini 3.8 Flash (Low)\n",
  stderr: "Fetching available models...\n",
  code: 0,
};

describe("readAntigravityAuthState", () => {
  it("reads a signed-out `agy models` run as unauthenticated", () => {
    expect(readAntigravityAuthState(SIGNED_OUT_MODELS)).toBe("unauthenticated");
  });

  it("reads the ACP session's auth-required error as unauthenticated", () => {
    expect(
      readAntigravityAuthState({
        stdout: "",
        stderr:
          '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Authentication required"},"id":2}',
        code: 1,
      }),
    ).toBe("unauthenticated");
  });

  it("reads a model list as authenticated", () => {
    expect(readAntigravityAuthState(SIGNED_IN_MODELS)).toBe("authenticated");
    expect(parseAntigravityModelLines(SIGNED_IN_MODELS.stdout)).toHaveLength(2);
  });

  it("never reports authenticated from a signed-out message, even with exit code 0", () => {
    expect(
      readAntigravityAuthState({
        stdout: "You are not logged into Antigravity.\n",
        stderr: "",
        code: 0,
      }),
    ).toBe("unauthenticated");
  });

  it("stays unknown for an unexplained failure", () => {
    expect(
      readAntigravityAuthState({ stdout: "", stderr: "fetch failed: socket hang up", code: 1 }),
    ).toBe("unknown");
  });
});

describe("readAntigravityModelsProbe", () => {
  it("returns the account state and the catalog from one run", () => {
    expect(readAntigravityModelsProbe(SIGNED_OUT_MODELS)).toEqual({
      authState: "unauthenticated",
      models: [],
    });
    expect(readAntigravityModelsProbe(SIGNED_IN_MODELS)).toMatchObject({
      authState: "authenticated",
    });
  });
});
