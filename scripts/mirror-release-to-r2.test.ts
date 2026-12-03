import { describe, expect, it } from "vitest";

import {
  buildLatestManifestPayload,
  compareReleaseTagsDesc,
  parseListObjectsV2Xml,
  parseMirrorCliArgs,
  selectKeysToPrune,
  sha256Hex,
  signS3Request,
} from "./mirror-release-to-r2.ts";

describe("mirror-release-to-r2", () => {
  it("orders semver release tags newest first", () => {
    const tags = ["v1.6.9", "v1.10.0", "v1.7.0", "v2.0.0", "v1.7.1"];
    expect([...tags].sort(compareReleaseTagsDesc)).toEqual([
      "v2.0.0",
      "v1.10.0",
      "v1.7.1",
      "v1.7.0",
      "v1.6.9",
    ]);
  });

  it("prunes only releases beyond the retention count and never deletes latest.json or currentTag", () => {
    const objects = [
      { key: "releases/latest.json", lastModifiedMs: 500 },
      { key: "releases/v1.7.0/Synara-1.7.0-arm64.dmg", lastModifiedMs: 400 },
      { key: "releases/v1.7.0/Synara-1.7.0-x64.exe", lastModifiedMs: 400 },
      { key: "releases/v1.6.8/Synara-1.6.8-arm64.dmg", lastModifiedMs: 300 },
      { key: "releases/v1.6.7/Synara-1.6.7-arm64.dmg", lastModifiedMs: 200 },
      { key: "releases/v1.6.5/Synara-1.6.5-arm64.dmg", lastModifiedMs: 100 },
      { key: "other/keep.txt", lastModifiedMs: 50 },
    ];

    expect(selectKeysToPrune(objects, "v1.7.0", 2)).toEqual([
      "releases/v1.6.7/Synara-1.6.7-arm64.dmg",
      "releases/v1.6.5/Synara-1.6.5-arm64.dmg",
    ]);

    expect(selectKeysToPrune(objects, "v1.7.0", 1)).toEqual([
      "releases/v1.6.8/Synara-1.6.8-arm64.dmg",
      "releases/v1.6.7/Synara-1.6.7-arm64.dmg",
      "releases/v1.6.5/Synara-1.6.5-arm64.dmg",
    ]);
  });

  it("requires all five platform installers before publishing latest.json", () => {
    const manifest = buildLatestManifestPayload({
      tag: "v1.7.0",
      assetNames: [
        "Synara-1.7.0-arm64.dmg",
        "Synara-1.7.0-x64.dmg",
        "Synara-1.7.0-x64.exe",
        "Synara-1.7.0-x86_64.AppImage",
        "Synara-1.7.0-arm64.AppImage",
      ],
      releasesUrl: "https://github.com/Emanuele-web04/synara/releases/tag/v1.7.0",
      publicBaseUrl: "https://downloads.trysynara.com",
      updatedAt: "2026-11-30T10:00:00.000Z",
    });

    expect(manifest.version).toBe("v1.7.0");
    expect(manifest.mac.arm64).toBe(
      "https://downloads.trysynara.com/releases/v1.7.0/Synara-1.7.0-arm64.dmg",
    );
    expect(manifest.source).toBe("https://downloads.trysynara.com/releases/latest.json");

    expect(() =>
      buildLatestManifestPayload({
        tag: "v1.7.0",
        assetNames: ["Synara-1.7.0-arm64.dmg"],
        releasesUrl: "https://github.com/Emanuele-web04/synara/releases/tag/v1.7.0",
        publicBaseUrl: "https://downloads.trysynara.com",
      }),
    ).toThrow(/missing one or more required platform installers/i);
  });

  it("parses S3 ListObjectsV2 XML including pagination tokens", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult>
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>tok&amp;1</NextContinuationToken>
        <Contents>
          <Key>releases/v1.7.0/Synara-1.7.0-arm64.dmg</Key>
          <LastModified>2026-11-30T09:00:00.000Z</LastModified>
        </Contents>
      </ListBucketResult>`;
    const parsed = parseListObjectsV2Xml(xml);
    expect(parsed.nextContinuationToken).toBe("tok&1");
    expect(parsed.objects).toEqual([
      {
        key: "releases/v1.7.0/Synara-1.7.0-arm64.dmg",
        lastModifiedMs: Date.parse("2026-11-30T09:00:00.000Z"),
      },
    ]);
  });

  it("signs S3 SigV4 requests deterministically", () => {
    const signed = signS3Request({
      method: "PUT",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      bucket: "synara-releases",
      key: "releases/v1.7.0/Synara-1.7.0-arm64.dmg",
      query: { partNumber: "1", uploadId: "abc" },
      headers: { "content-type": "application/octet-stream" },
      payloadHash: sha256Hex("hello"),
      credentials: {
        accessKeyId: "AKIA_TEST",
        secretAccessKey: "SECRET_TEST",
      },
      now: new Date("2026-11-30T10:00:00.000Z"),
    });

    expect(signed.url).toBe(
      "https://acct.r2.cloudflarestorage.com/synara-releases/releases/v1.7.0/Synara-1.7.0-arm64.dmg?partNumber=1&uploadId=abc",
    );
    expect(signed.headers["x-amz-date"]).toBe("20261130T100000Z");
    expect(signed.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/20261130\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
  });

  it("parses CLI arguments and rejects invalid retention values", () => {
    const parsed = parseMirrorCliArgs([
      "--tag",
      "v1.7.0",
      "--assets-dir",
      "./release-assets",
      "--releases-url",
      "https://github.com/Emanuele-web04/synara/releases/tag/v1.7.0",
      "--keep-releases",
      "3",
      "--dry-run",
    ]);
    expect(parsed.tag).toBe("v1.7.0");
    expect(parsed.keepReleases).toBe(3);
    expect(parsed.dryRun).toBe(true);

    expect(() =>
      parseMirrorCliArgs([
        "--tag",
        "v1.7.0",
        "--assets-dir",
        "./release-assets",
        "--releases-url",
        "https://github.com/Emanuele-web04/synara/releases/tag/v1.7.0",
        "--keep-releases",
        "0",
      ]),
    ).toThrow(/Invalid --keep-releases/);
  });
});
