import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifySshFailure } from "./sshBootstrap";
import { listSshAliases } from "./sshTransport";

describe("listSshAliases", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "synara-ssh-config-"));
    await mkdir(join(home, ".ssh", "config.d"), { recursive: true });
    vi.stubEnv("HOME", home);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  it("follows relative, home and glob includes and skips wildcard patterns", async () => {
    await writeFile(
      join(home, ".ssh", "config"),
      [
        "Include config.d/*.conf",
        "Include ~/.orb/ssh_config",
        "Host sandbox *.internal !blocked",
        "  HostName 10.0.4.21",
        "Host gpu-box",
      ].join("\n"),
    );
    await writeFile(join(home, ".ssh", "config.d", "b.conf"), "Host staging\n");
    await writeFile(join(home, ".ssh", "config.d", "a.conf"), "Host dev-a\n");
    await writeFile(join(home, ".ssh", "config.d", "ignored.txt"), "Host ignored\n");
    await mkdir(join(home, ".orb"));
    await writeFile(join(home, ".orb", "ssh_config"), "Host orb\nInclude ../.ssh/config\n");

    expect(await listSshAliases()).toEqual(["dev-a", "staging", "orb", "sandbox", "gpu-box"]);
  });

  it("returns nothing when there is no SSH config", async () => {
    await rm(join(home, ".ssh"), { recursive: true });
    expect(await listSshAliases()).toEqual([]);
  });
});

describe("classifySshFailure", () => {
  it("never reports a changed host key as an unknown one", () => {
    expect(
      classifySshFailure(
        "@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.\n",
      ),
    ).toBe("host-key-changed");
  });

  it.each([
    [
      "No ED25519 host key is known for sandbox and you have requested strict checking.\nHost key verification failed.",
      "host-key-unknown",
    ],
    ["dev@10.0.4.21: Permission denied (publickey).", "auth"],
    ["ssh: Could not resolve hostname sandbox: nodename nor servname provided", "unreachable"],
    ["ssh: connect to host 10.0.4.21 port 22: Operation timed out", "unreachable"],
  ] as const)("maps %j to %s", (stderr, problem) => {
    expect(classifySshFailure(stderr)).toBe(problem);
  });
});
