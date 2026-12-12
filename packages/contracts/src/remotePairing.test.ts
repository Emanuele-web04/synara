import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { RemoteAccessRequest, SshHostAlias, SshHostTarget } from "./remotePairing";

describe("SSH host destinations", () => {
  const valid = Schema.is(SshHostTarget);

  it.each(["dev-box", "vps.example.test", "deploy@192.0.2.10", "deploy@vps.example.test"])(
    "accepts %s",
    (target) => expect(valid(target)).toBe(true),
  );

  it.each([
    "-option",
    "-user@host",
    "user@-host",
    "user@host extra",
    "user@host\n",
    "user@host@extra",
    "ssh://user@host",
    "user@host:2222",
    "user@",
    "user@host/path",
  ])("rejects %j as a destination", (target) => expect(valid(target)).toBe(false));

  it("carries a manual target through each SSH setup RPC without treating it as a config alias", () => {
    const target = "deploy@192.0.2.10";
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(RemoteAccessRequest));
    for (const operation of [
      "probe-ssh-host",
      "copy-ssh-runtime",
      "ssh-runtime-progress",
      "add-ssh-host",
    ] as const) {
      expect(decode({ operation, alias: target })).toEqual({ operation, alias: target });
    }
    const lookup = { operation: "list-ssh-aliases", only: ["dev-box", target] };
    expect(decode(lookup)).toEqual(lookup);
    expect(Schema.is(SshHostAlias)(target)).toBe(false);
  });
});
