import { describe, expect, it } from "vitest";
import { Schema } from "effect";

import {
  ACCOUNT_ENDPOINT_URL_MAX_LENGTH,
  ACCOUNT_NAME_MAX_LENGTH,
  AccountHostEndpoint,
  PublishedHostEndpoint,
  RemoteTunnelResponse,
  AccountErrorBody,
  AccountHost,
  AccountMe,
  InstanceInfo,
  OrganizationRequiredBody,
  UpdateProfileRequest,
} from "./account";

const decodeInstanceInfo = Schema.decodeUnknownSync(InstanceInfo);
const decodeAccountHost = Schema.decodeUnknownSync(AccountHost);
const decodeAccountMe = Schema.decodeUnknownSync(AccountMe);
const decodeOrganizationRequired = Schema.decodeUnknownSync(OrganizationRequiredBody);

function hostPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "host_1",
    environmentId: "env-1",
    name: "My Laptop",
    platform: "darwin",
    kind: "local",
    endpoints: [],
    ownerUserId: "user_1",
    discoverable: true,
    linked: true,
    keyGeneration: 2,
    createdAt: "2026-08-01T00:00:00.000Z",
    lastSeenAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("AccountHostEndpoint", () => {
  it("keeps availability optional, response-only and bounded to known values", () => {
    const endpoint = { transport: "cloudflare", url: "https://managed.example.test" };
    const decode = Schema.decodeUnknownSync(PublishedHostEndpoint);
    expect(decode(endpoint)).toEqual(endpoint);
    for (const tunnelStatus of ["online", "offline"]) {
      const current = { ...endpoint, tunnelStatus };
      expect(decode(current)).toEqual(current);
      expect(Schema.decodeUnknownSync(AccountHostEndpoint)(current)).toEqual(endpoint);
    }
    expect(() => decode({ ...endpoint, tunnelStatus: "other" })).toThrow();
    const legacy = { tunnelId: "id", hostname: "managed.example.test", connectorToken: "fixture" };
    const provision = Schema.decodeUnknownSync(RemoteTunnelResponse);
    expect(provision(legacy)).toEqual(legacy);
    expect(() => provision({ ...legacy, connectorGeneration: "x".repeat(65) })).toThrow();
  });

  it("bounds each endpoint URL", () => {
    const prefix = "https://";
    const atLimit = `${prefix}${"a".repeat(ACCOUNT_ENDPOINT_URL_MAX_LENGTH - prefix.length)}`;
    expect(
      Schema.decodeUnknownSync(AccountHostEndpoint)({ url: atLimit, transport: "lan" }).url,
    ).toHaveLength(ACCOUNT_ENDPOINT_URL_MAX_LENGTH);
    expect(() =>
      Schema.decodeUnknownSync(AccountHostEndpoint)({ url: `${atLimit}a`, transport: "lan" }),
    ).toThrow();
  });
});

describe("UpdateProfileRequest", () => {
  it("bounds the display name", () => {
    const base = { handle: "ada", avatarColor: "#22c55e" };
    const decode = Schema.decodeUnknownSync(UpdateProfileRequest);
    expect(
      decode({ ...base, displayName: "a".repeat(ACCOUNT_NAME_MAX_LENGTH) }).displayName,
    ).toHaveLength(ACCOUNT_NAME_MAX_LENGTH);
    expect(() =>
      decode({ ...base, displayName: "a".repeat(ACCOUNT_NAME_MAX_LENGTH + 1) }),
    ).toThrow();
  });
});

describe("AccountHost", () => {
  it("requires ownership and link state after the keypair cutover", () => {
    expect(decodeAccountHost(hostPayload())).toMatchObject({
      ownerUserId: "user_1",
      discoverable: true,
      linked: true,
      keyGeneration: 2,
    });
    const { ownerUserId: _omitted, ...withoutOwner } = hostPayload();
    expect(() => decodeAccountHost(withoutOwner)).toThrow();
  });

  it("rejects the retired public endpoint transport", () => {
    expect(() =>
      decodeAccountHost(
        hostPayload({ endpoints: [{ url: "https://relay.example.com", transport: "public" }] }),
      ),
    ).toThrow();
  });
});

describe("AccountMe", () => {
  it("rejects a caller with no organization", () => {
    expect(() =>
      decodeAccountMe({ id: "user_1", name: "Ada Lovelace", email: "ada@example.com" }),
    ).toThrow();
  });
});

describe("OrganizationRequiredBody", () => {
  it("accepts an empty organization list", () => {
    expect(
      decodeOrganizationRequired({
        error: "organization_required",
        message: "No workspace",
        organizations: [],
      }).organizations,
    ).toEqual([]);
  });

  it("rejects another error code and a body with no organizations", () => {
    expect(() =>
      decodeOrganizationRequired({
        error: "unauthorized",
        message: "Nope",
        organizations: [],
      }),
    ).toThrow();
    expect(() =>
      decodeOrganizationRequired({ error: "organization_required", message: "Nope" }),
    ).toThrow();
  });

  it("also decodes as the generic error body, since organization_required is a real code", () => {
    expect(
      Schema.decodeUnknownSync(AccountErrorBody)({
        error: "organization_required",
        message: "Pick a workspace",
        organizations: [{ id: "org_1", name: "Personal" }],
      }).error,
    ).toBe("organization_required");
  });
});

describe("InstanceInfo", () => {
  it("rejects a blank client id", () => {
    expect(() =>
      decodeInstanceInfo({
        version: "1.2.3",
        authMode: "workos",
        clientId: "   ",
        workosApiUrl: "https://api.workos.com",
      }),
    ).toThrow();
  });
});

describe("profile theme accent", () => {
  const base = { handle: "ada", displayName: "Ada", avatarColor: "#22c55e" };
  const decode = Schema.decodeUnknownSync(UpdateProfileRequest);
  it.each([undefined, null, { light: "#AABBCC", dark: "#123456" }])(
    "accepts the compatible accent value %j",
    (themeAccent) => {
      expect(
        decode({ ...base, ...(themeAccent !== undefined ? { themeAccent } : {}) }).themeAccent,
      ).toEqual(themeAccent);
    },
  );
  it.each([
    { light: "red", dark: "#123456" },
    { light: "#123", dark: "#123456" },
    { light: "#123456" },
    { light: "#123456", dark: "#12345678" },
  ])("rejects invalid accent pairs %j", (themeAccent) => {
    expect(() => decode({ ...base, themeAccent })).toThrow();
  });
});

describe("profile social links", () => {
  const base = { handle: "ada", displayName: "Ada", avatarColor: "#22c55e" };
  const decode = Schema.decodeUnknownSync(UpdateProfileRequest);
  it.each([undefined, null, {}, { x: "ada_l", github: "ada-l", youtube: null }])(
    "accepts the links value %j",
    (socialLinks) => {
      expect(
        decode({ ...base, ...(socialLinks !== undefined ? { socialLinks } : {}) }).socialLinks,
      ).toEqual(socialLinks);
    },
  );
  it.each([
    { x: "https://x.com/ada" },
    { github: "-ada" },
    { linkedin: "ab" },
    { threads: "a/b" },
    { x: 42 },
  ])("rejects invalid links %j", (socialLinks) => {
    expect(() => decode({ ...base, socialLinks })).toThrow();
  });
});
