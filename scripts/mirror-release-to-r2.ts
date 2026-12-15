#!/usr/bin/env node
// FILE: mirror-release-to-r2.ts
// Purpose: Mirrors published stable desktop installers to Cloudflare R2 via S3 multipart upload,
//          writes an atomic releases/latest.json manifest, and prunes older mirrored releases so
//          account storage stays permanently within the R2 Free Tier.
// Layer: Release/distribution script
// Depends on: Node built-ins (crypto, fs, path) and @synara/shared/releaseDownloads.

import { createHash, createHmac } from "node:crypto";
import { openSync, readSync, closeSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildMirrorReleaseDownloads,
  isInstallerAssetName,
  RELEASE_DOWNLOADS_MANIFEST_PATH,
  RELEASE_DOWNLOADS_MIRROR_BASE_URL,
  type ReleaseDownloads,
} from "@synara/shared/releaseDownloads";

const S3_REGION = "auto";
const S3_SERVICE = "s3";
const DEFAULT_BUCKET = "synara-releases";
const DEFAULT_KEEP_RELEASES = 2;
const DEFAULT_PART_SIZE_BYTES = 16 * 1024 * 1024;
const DEFAULT_PART_CONCURRENCY = 4;
const MAX_UPLOAD_RETRIES = 3;
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface R2Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly endpoint: string;
  readonly bucket: string;
}

export interface MirrorReleaseOptions {
  readonly tag: string;
  readonly assetsDir: string;
  readonly releasesUrl: string;
  readonly publicBaseUrl: string;
  readonly keepReleases: number;
  readonly dryRun: boolean;
  readonly partSizeBytes?: number;
  readonly partConcurrency?: number;
}

export interface ListedR2Object {
  readonly key: string;
  readonly lastModifiedMs: number;
}

export function sha256Hex(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeS3KeyPath(key: string): string {
  return key
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function buildCanonicalQueryString(query: Record<string, string>): string {
  return Object.entries(query)
    .sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
    )
    .map(([key, value]) => `${encodeQueryValue(key)}=${encodeQueryValue(value)}`)
    .join("&");
}

export function signS3Request(input: {
  readonly method: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly key?: string;
  readonly query?: Record<string, string>;
  readonly headers?: Record<string, string>;
  readonly payloadHash: string;
  readonly credentials: Pick<R2Credentials, "accessKeyId" | "secretAccessKey" | "sessionToken">;
  readonly now?: Date;
}): { readonly url: string; readonly headers: Record<string, string> } {
  const endpointUrl = new URL(input.endpoint);
  const keyPath = input.key ? `/${encodeS3KeyPath(input.key)}` : "";
  const canonicalUri = `/${encodeURIComponent(input.bucket)}${keyPath}`;
  const canonicalQuery = buildCanonicalQueryString(input.query ?? {});
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);

  const rawHeaders: Record<string, string> = {
    host: endpointUrl.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": amzDate,
    ...(input.credentials.sessionToken
      ? { "x-amz-security-token": input.credentials.sessionToken }
      : {}),
    ...input.headers,
  };

  const normalizedEntries = Object.entries(rawHeaders)
    .map(([k, v]) => [k.toLowerCase().trim(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => a.localeCompare(b));

  const canonicalHeaders = normalizedEntries.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = normalizedEntries.map(([k]) => k).join(";");

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${S3_REGION}/${S3_SERVICE}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${input.credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, S3_REGION);
  const kService = hmacSha256(kRegion, S3_SERVICE);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {};
  for (const [k, v] of normalizedEntries) {
    if (k !== "host") outHeaders[k] = v;
  }
  outHeaders.authorization = authorization;

  const url = `${endpointUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return { url, headers: outHeaders };
}

function parseSemverTag(tag: string): readonly [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareReleaseTagsDesc(a: string, b: string): number {
  const aVer = parseSemverTag(a);
  const bVer = parseSemverTag(b);
  if (aVer && bVer) {
    for (let i = 0; i < 3; i += 1) {
      if (aVer[i] !== bVer[i]) return bVer[i]! - aVer[i]!;
    }
    return 0;
  }
  if (aVer) return -1;
  if (bVer) return 1;
  return b.localeCompare(a);
}

/**
 * Selects keys under `releases/<tag>/...` that belong to releases beyond the
 * retention budget. Always keeps `currentTag` and never deletes `releases/latest.json`.
 */
export function selectKeysToPrune(
  objects: ReadonlyArray<ListedR2Object>,
  currentTag: string,
  keepReleases: number,
): string[] {
  const effectiveKeep = Math.max(1, keepReleases);
  const tagLastModified = new Map<string, number>();

  for (const obj of objects) {
    if (!obj.key.startsWith("releases/")) continue;
    const rest = obj.key.slice("releases/".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) continue; // top-level file like releases/latest.json
    const tag = rest.slice(0, slashIdx);
    const prev = tagLastModified.get(tag) ?? 0;
    if (obj.lastModifiedMs >= prev) {
      tagLastModified.set(tag, obj.lastModifiedMs);
    }
  }

  const otherTags = [...tagLastModified.keys()]
    .filter((tag) => tag !== currentTag)
    .sort((a, b) => {
      const semverDiff = compareReleaseTagsDesc(a, b);
      if (semverDiff !== 0) return semverDiff;
      return (tagLastModified.get(b) ?? 0) - (tagLastModified.get(a) ?? 0);
    });

  const keepTags = new Set<string>([currentTag, ...otherTags.slice(0, effectiveKeep - 1)]);

  const toDelete: string[] = [];
  for (const obj of objects) {
    if (!obj.key.startsWith("releases/")) continue;
    const rest = obj.key.slice("releases/".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) continue;
    const tag = rest.slice(0, slashIdx);
    if (!keepTags.has(tag)) {
      toDelete.push(obj.key);
    }
  }
  return toDelete;
}

export function discoverInstallerFiles(assetsDir: string): string[] {
  return readdirSync(assetsDir)
    .filter((name) => isInstallerAssetName(name))
    .sort()
    .map((name) => join(assetsDir, name));
}

export function buildLatestManifestPayload(input: {
  readonly tag: string;
  readonly assetNames: ReadonlyArray<string>;
  readonly releasesUrl: string;
  readonly publicBaseUrl: string;
  readonly updatedAt?: string;
}): ReleaseDownloads & { readonly updatedAt: string; readonly source: string } {
  const mapped = buildMirrorReleaseDownloads(
    {
      tag_name: input.tag,
      html_url: input.releasesUrl,
      assets: input.assetNames.map((name) => ({ name })),
    },
    input.publicBaseUrl,
    input.releasesUrl,
  );

  if (
    !mapped.version ||
    mapped.mac.arm64 === mapped.releasesUrl ||
    mapped.mac.x64 === mapped.releasesUrl ||
    mapped.windows === mapped.releasesUrl ||
    mapped.linux.x64 === mapped.releasesUrl ||
    mapped.linux.arm64 === mapped.releasesUrl
  ) {
    throw new Error(
      `Refusing to publish R2 manifest for ${input.tag}: missing one or more required platform installers (${input.assetNames.join(", ") || "none"}).`,
    );
  }

  return {
    ...mapped,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    source: `${input.publicBaseUrl.replace(/\/+$/, "")}/${RELEASE_DOWNLOADS_MANIFEST_PATH}`,
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function extractXmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match?.[1] !== undefined ? decodeXmlEntities(match[1]) : null;
}

export function parseListObjectsV2Xml(xml: string): {
  readonly objects: ListedR2Object[];
  readonly nextContinuationToken: string | null;
} {
  const objects: ListedR2Object[] = [];
  const blockRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(xml)) !== null) {
    const block = match[1]!;
    const key = extractXmlTag(block, "Key");
    const lastModified = extractXmlTag(block, "LastModified");
    if (key) {
      const parsedMs = lastModified ? Date.parse(lastModified) : 0;
      objects.push({ key, lastModifiedMs: Number.isFinite(parsedMs) ? parsedMs : 0 });
    }
  }
  const isTruncated = extractXmlTag(xml, "IsTruncated") === "true";
  const nextContinuationToken = isTruncated ? extractXmlTag(xml, "NextContinuationToken") : null;
  return { objects, nextContinuationToken };
}

async function s3Request(
  credentials: R2Credentials,
  input: {
    readonly method: string;
    readonly key?: string;
    readonly query?: Record<string, string>;
    readonly headers?: Record<string, string>;
    readonly body?: Buffer | Uint8Array | string;
  },
): Promise<Response> {
  const payloadHash = input.body !== undefined ? sha256Hex(input.body) : EMPTY_SHA256;
  const signed = signS3Request({
    method: input.method,
    endpoint: credentials.endpoint,
    bucket: credentials.bucket,
    ...(input.key ? { key: input.key } : {}),
    ...(input.query ? { query: input.query } : {}),
    ...(input.headers ? { headers: input.headers } : {}),
    payloadHash,
    credentials,
  });
  return fetch(signed.url, {
    method: input.method,
    headers: signed.headers,
    ...(input.body !== undefined
      ? {
          body:
            typeof input.body === "string"
              ? input.body
              : new Uint8Array(input.body.buffer, input.body.byteOffset, input.body.byteLength),
        }
      : {}),
  });
}

async function headObjectSize(credentials: R2Credentials, key: string): Promise<number | null> {
  const response = await s3Request(credentials, { method: "HEAD", key });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`HEAD ${key} failed with HTTP ${response.status}`);
  }
  const rawLength = response.headers.get("content-length");
  const parsed = rawLength ? Number(rawLength) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

async function putSmallObject(
  credentials: R2Credentials,
  key: string,
  body: Buffer | string,
  headers: Record<string, string>,
): Promise<void> {
  const response = await s3Request(credentials, {
    method: "PUT",
    key,
    body,
    headers,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`PUT ${key} failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
}

async function uploadPartWithRetry(
  credentials: R2Credentials,
  key: string,
  uploadId: string,
  partNumber: number,
  chunk: Buffer,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_UPLOAD_RETRIES; attempt += 1) {
    try {
      const response = await s3Request(credentials, {
        method: "PUT",
        key,
        query: { partNumber: String(partNumber), uploadId },
        body: chunk,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
      }
      const etag = response.headers.get("etag");
      if (!etag) throw new Error("Missing ETag in UploadPart response");
      return etag;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_UPLOAD_RETRIES) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, attempt * 1000));
      }
    }
  }
  throw new Error(
    `Failed uploading part ${partNumber} of ${key} after ${MAX_UPLOAD_RETRIES} attempts: ${String(lastError)}`,
  );
}

async function uploadFileMultipart(
  credentials: R2Credentials,
  filePath: string,
  key: string,
  headers: Record<string, string>,
  partSizeBytes: number,
  partConcurrency: number,
): Promise<{ readonly skipped: boolean; readonly bytes: number }> {
  const fileSize = statSync(filePath).size;
  const existingSize = await headObjectSize(credentials, key);
  if (existingSize === fileSize) {
    return { skipped: true, bytes: fileSize };
  }

  const createResp = await s3Request(credentials, {
    method: "POST",
    key,
    query: { uploads: "" },
    headers,
  });
  if (!createResp.ok) {
    const text = await createResp.text().catch(() => "");
    throw new Error(
      `CreateMultipartUpload ${key} failed with HTTP ${createResp.status}: ${text.slice(0, 300)}`,
    );
  }
  const createXml = await createResp.text();
  const uploadId = extractXmlTag(createXml, "UploadId");
  if (!uploadId) {
    throw new Error(`CreateMultipartUpload ${key} returned no UploadId.`);
  }

  const totalParts = Math.max(1, Math.ceil(fileSize / partSizeBytes));
  const completedParts: Array<{ partNumber: number; etag: string }> = new Array(totalParts);
  const fd = openSync(filePath, "r");

  try {
    let nextPart = 1;
    const worker = async (): Promise<void> => {
      for (;;) {
        const partNumber = nextPart;
        if (partNumber > totalParts) return;
        nextPart += 1;

        const offset = (partNumber - 1) * partSizeBytes;
        const length = Math.min(partSizeBytes, fileSize - offset);
        const chunk = Buffer.allocUnsafe(length);
        let bytesRead = 0;
        while (bytesRead < length) {
          const read = readSync(fd, chunk, bytesRead, length - bytesRead, offset + bytesRead);
          if (read <= 0) {
            throw new Error(`Unexpected EOF reading ${filePath} at offset ${offset + bytesRead}`);
          }
          bytesRead += read;
        }
        const etag = await uploadPartWithRetry(credentials, key, uploadId, partNumber, chunk);
        completedParts[partNumber - 1] = { partNumber, etag };
      }
    };

    const workers = Array.from({ length: Math.min(partConcurrency, totalParts) }, () => worker());
    await Promise.all(workers);

    const completeBody = [
      "<CompleteMultipartUpload>",
      ...completedParts.map(
        (part) =>
          `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${part.etag}</ETag></Part>`,
      ),
      "</CompleteMultipartUpload>",
    ].join("");

    const completeResp = await s3Request(credentials, {
      method: "POST",
      key,
      query: { uploadId },
      headers: { "content-type": "application/xml" },
      body: completeBody,
    });
    if (!completeResp.ok) {
      const text = await completeResp.text().catch(() => "");
      throw new Error(
        `CompleteMultipartUpload ${key} failed with HTTP ${completeResp.status}: ${text.slice(0, 300)}`,
      );
    }
  } catch (error) {
    await s3Request(credentials, {
      method: "DELETE",
      key,
      query: { uploadId },
    }).catch(() => {});
    throw error;
  } finally {
    closeSync(fd);
  }

  const verifiedSize = await headObjectSize(credentials, key);
  if (verifiedSize !== fileSize) {
    throw new Error(
      `Post-upload verification failed for ${key}: expected ${fileSize} bytes, got ${verifiedSize ?? "missing"}.`,
    );
  }
  return { skipped: false, bytes: fileSize };
}

async function listObjectsWithPrefix(
  credentials: R2Credentials,
  prefix: string,
): Promise<ListedR2Object[]> {
  const all: ListedR2Object[] = [];
  let continuationToken: string | null = null;
  for (;;) {
    const query: Record<string, string> = {
      "list-type": "2",
      prefix,
      ...(continuationToken ? { "continuation-token": continuationToken } : {}),
    };
    const response = await s3Request(credentials, { method: "GET", query });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`ListObjectsV2 failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    const page = parseListObjectsV2Xml(await response.text());
    all.push(...page.objects);
    if (!page.nextContinuationToken) break;
    continuationToken = page.nextContinuationToken;
  }
  return all;
}

async function deleteObject(credentials: R2Credentials, key: string): Promise<void> {
  const response = await s3Request(credentials, { method: "DELETE", key });
  if (!response.ok && response.status !== 404) {
    const text = await response.text().catch(() => "");
    throw new Error(`DELETE ${key} failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
}

export async function mirrorReleaseToR2(
  credentials: R2Credentials,
  options: MirrorReleaseOptions,
): Promise<void> {
  const files = discoverInstallerFiles(options.assetsDir);
  const assetNames = files.map((filePath) => basename(filePath));
  const manifest = buildLatestManifestPayload({
    tag: options.tag,
    assetNames,
    releasesUrl: options.releasesUrl,
    publicBaseUrl: options.publicBaseUrl,
  });

  if (options.dryRun) {
    console.log(`[r2-mirror] Dry run for ${options.tag}: ${assetNames.join(", ")}`);
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  const partSizeBytes = options.partSizeBytes ?? DEFAULT_PART_SIZE_BYTES;
  const partConcurrency = options.partConcurrency ?? DEFAULT_PART_CONCURRENCY;
  const startedAt = Date.now();

  await Promise.all(
    files.map(async (filePath) => {
      const fileName = basename(filePath);
      const key = `releases/${options.tag}/${fileName}`;
      const result = await uploadFileMultipart(
        credentials,
        filePath,
        key,
        {
          "content-type": "application/octet-stream",
          "cache-control": "public, max-age=31536000, immutable",
          "content-disposition": `attachment; filename="${fileName}"`,
        },
        partSizeBytes,
        partConcurrency,
      );
      const sizeMiB = (result.bytes / (1024 * 1024)).toFixed(1);
      console.log(
        `[r2-mirror] ${result.skipped ? "Already present" : "Uploaded"} ${key} (${sizeMiB} MiB)`,
      );
    }),
  );

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  await putSmallObject(credentials, RELEASE_DOWNLOADS_MANIFEST_PATH, manifestJson, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=60, must-revalidate",
  });
  console.log(`[r2-mirror] Published ${RELEASE_DOWNLOADS_MANIFEST_PATH} for ${options.tag}`);

  const existingObjects = await listObjectsWithPrefix(credentials, "releases/");
  const keysToDelete = selectKeysToPrune(existingObjects, options.tag, options.keepReleases);
  for (const key of keysToDelete) {
    await deleteObject(credentials, key);
    console.log(`[r2-mirror] Pruned old release object ${key}`);
  }

  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[r2-mirror] Completed ${options.tag} in ${elapsedSeconds}s (kept up to ${options.keepReleases} release(s), pruned ${keysToDelete.length} object(s)).`,
  );
}

function resolveCredentialsFromEnv(env: NodeJS.ProcessEnv): R2Credentials {
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const sessionToken = env.R2_SESSION_TOKEN?.trim() || undefined;
  const bucket = env.R2_BUCKET?.trim() || DEFAULT_BUCKET;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const endpoint =
    env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined);

  if (!accessKeyId || !secretAccessKey || !endpoint) {
    throw new Error(
      "Missing R2 credentials. Set R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_ENDPOINT (or CLOUDFLARE_ACCOUNT_ID).",
    );
  }
  return {
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
    endpoint,
    bucket,
  };
}

export function parseMirrorCliArgs(argv: ReadonlyArray<string>): MirrorReleaseOptions {
  let tag: string | undefined;
  let assetsDir: string | undefined;
  let releasesUrl: string | undefined;
  let publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.trim() || RELEASE_DOWNLOADS_MIRROR_BASE_URL;
  let keepReleases = DEFAULT_KEEP_RELEASES;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    const next = argv[i + 1];
    if (!arg?.startsWith("--") || next === undefined) {
      throw new Error(`Invalid argument near ${arg ?? "<end>"}.`);
    }
    i += 1;
    if (arg === "--tag") tag = next;
    else if (arg === "--assets-dir") assetsDir = resolve(next);
    else if (arg === "--releases-url") releasesUrl = next;
    else if (arg === "--public-base-url") publicBaseUrl = next;
    else if (arg === "--keep-releases") {
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --keep-releases value: ${next}`);
      }
      keepReleases = parsed;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!tag || !assetsDir || !releasesUrl) {
    throw new Error("Required flags: --tag <tag> --assets-dir <dir> --releases-url <url>");
  }

  return { tag, assetsDir, releasesUrl, publicBaseUrl, keepReleases, dryRun };
}

async function main(): Promise<void> {
  const options = parseMirrorCliArgs(process.argv.slice(2));
  const credentials = options.dryRun
    ? {
        accessKeyId: "dry-run",
        secretAccessKey: "dry-run",
        endpoint: "https://example.invalid",
        bucket: DEFAULT_BUCKET,
      }
    : resolveCredentialsFromEnv(process.env);
  await mirrorReleaseToR2(credentials, options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[r2-mirror] Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
