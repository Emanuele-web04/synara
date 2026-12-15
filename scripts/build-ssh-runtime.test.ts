import { describe, expect, it } from "vitest";

import { nodeReleaseDigest } from "./build-ssh-runtime";

describe("nodeReleaseDigest", () => {
  const shasums = [
    `${"a".repeat(64)}  node-v24.13.1-linux-arm64.tar.xz`,
    `${"b".repeat(64)}  node-v24.13.1-linux-x64.tar.xz`,
    `${"c".repeat(64)}  node-v24.13.1-linux-x64.tar.gz`,
  ].join("\n");

  it("returns the digest listed for the exact file", () => {
    expect(nodeReleaseDigest(shasums, "node-v24.13.1-linux-x64.tar.xz")).toBe("b".repeat(64));
  });

  it("refuses files the checksum list does not name", () => {
    expect(nodeReleaseDigest(shasums, "node-v24.13.1-linux-x64")).toBeUndefined();
    expect(nodeReleaseDigest("zzz  node.tar.xz", "node.tar.xz")).toBeUndefined();
  });
});
