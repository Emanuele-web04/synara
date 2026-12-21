import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildAcpSpawnProcessEnv } from "./AcpSessionRuntime.ts";

describe("buildAcpSpawnProcessEnv", () => {
  it("scrubs ambient provider credentials before applying ACP flags and selected credentials", () => {
    const root = mkdtempSync(join(tmpdir(), "synara-grok-env-"));
    try {
      const env = buildAcpSpawnProcessEnv(
        {
          command: "grok",
          args: ["agent", "stdio"],
          env: { NO_BROWSER: "true" },
          providerEnvironment: {
            driver: "grok",
            instanceId: "grok_work",
            environment: { GROK_CODE_XAI_API_KEY: "selected-account-b" },
            homeDir: root,
            isolationRootDir: join(root, "state"),
          },
        },
        {
          PATH: "/usr/bin",
          HTTPS_PROXY: "http://proxy.example",
          XAI_API_KEY: "ambient-account-a",
        },
      );

      expect(env.XAI_API_KEY).toBeUndefined();
      expect(env.GROK_CODE_XAI_API_KEY).toBe("selected-account-b");
      expect(env.NO_BROWSER).toBe("true");
      expect(env.PATH).toBe("/usr/bin");
      expect(env.HTTPS_PROXY).toBe("http://proxy.example");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("applies Mistral Vibe credential grants to the final default child env", () => {
    const env = buildAcpSpawnProcessEnv(
      {
        command: "vibe-acp",
        args: [],
        providerEnvironment: { driver: "mistralVibe" },
        credentialProvider: "mistralVibe",
      },
      {
        PATH: "/usr/bin",
        MISTRAL_API_KEY: "ambient-mistral",
        ANTHROPIC_API_KEY: "ambient-anthropic",
        AWS_ACCESS_KEY_ID: "ambient-aws",
      },
    );

    expect(env.PATH).toBe("/usr/bin");
    expect(env.MISTRAL_API_KEY).toBe("ambient-mistral");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
  });

  it("does not restore ambient credentials for an isolated Mistral Vibe account", () => {
    const root = mkdtempSync(join(tmpdir(), "synara-mistral-vibe-env-"));
    try {
      const env = buildAcpSpawnProcessEnv(
        {
          command: "vibe-acp",
          args: [],
          providerEnvironment: {
            driver: "mistralVibe",
            instanceId: "mistralVibe_work",
            environment: { MISTRAL_API_KEY: "selected-mistral" },
            homeDir: root,
            isolationRootDir: join(root, "state"),
          },
          credentialProvider: "mistralVibe",
        },
        {
          PATH: "/usr/bin",
          HOME: "/ambient/home",
          MISTRAL_API_KEY: "ambient-mistral",
          ANTHROPIC_API_KEY: "ambient-anthropic",
          AWS_ACCESS_KEY_ID: "ambient-aws",
        },
      );

      expect(env.MISTRAL_API_KEY).toBe("selected-mistral");
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(env.HOME).not.toBe("/ambient/home");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves legacy generic ACP environment overlay behavior", () => {
    const env = buildAcpSpawnProcessEnv(
      { command: "custom-acp", args: [], env: { CUSTOM_VALUE: "selected" } },
      { PATH: "/usr/bin", CUSTOM_VALUE: "ambient" },
    );

    expect(env).toEqual({ PATH: "/usr/bin", CUSTOM_VALUE: "selected" });
  });
});
