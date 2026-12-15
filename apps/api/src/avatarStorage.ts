import { createHash, createHmac } from "node:crypto";
import type { AvatarStorageConfig } from "./config";

export interface AvatarStorage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
}

const SIGV4_SERVICE = "s3";

export const AVATAR_STORAGE_TIMEOUT_MS = 30_000;

/** The key contains the content hash, so avatars are immutable and a year-long immutable cache is safe. */
const AVATAR_CACHE_CONTROL = "public, max-age=31536000, immutable";

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

type S3SigningConfig = Pick<
  AvatarStorageConfig,
  "endpoint" | "region" | "bucket" | "accessKeyId" | "secretAccessKey"
>;

type S3RequestOptions = {
  body?: Uint8Array;
  headers?: Record<string, string>;
  signal: AbortSignal;
  redirect?: NonNullable<RequestInit["redirect"]>;
};

export type S3Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Signing region comes from S3_REGION: "auto" for R2 (MinIO accepts it), while real AWS needs the bucket's region. */
export function createSignedS3Request(config: S3SigningConfig, fetchFn: S3Fetch) {
  const endpoint = new URL(config.endpoint);
  const region = config.region;

  return (
    method: "PUT" | "GET" | "DELETE",
    key: string,
    { body, headers: extraHeaders, ...options }: S3RequestOptions,
  ): Promise<Response> => {
    // Keep path separators literal in the canonical path as required by S3.
    const canonicalPath = `/${config.bucket}/${key
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}`;
    const now = new Date();
    const amzDate = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(body ?? "");

    const headers: Record<string, string> = {
      host: endpoint.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...extraHeaders,
    };
    const signedHeaderNames = Object.keys(headers)
      .map((name) => name.toLowerCase())
      .sort();
    const canonicalHeaders = signedHeaderNames
      .map((name) => `${name}:${headers[name]!.trim()}\n`)
      .join("");
    const signedHeaders = signedHeaderNames.join(";");

    const canonicalRequest = [
      method,
      canonicalPath,
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/${SIGV4_SERVICE}/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), region), SIGV4_SERVICE),
      "aws4_request",
    );
    const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

    return fetchFn(`${endpoint.origin}${canonicalPath}`, {
      ...options,
      method,
      headers: {
        ...headers,
        authorization:
          `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
          `SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      ...(body !== undefined ? { body } : {}),
    });
  };
}

export function createAvatarStorage(
  config: AvatarStorageConfig,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = AVATAR_STORAGE_TIMEOUT_MS,
): AvatarStorage {
  const signedRequest = createSignedS3Request(config, fetchFn);

  async function request(
    method: "PUT" | "DELETE",
    key: string,
    body: Uint8Array | undefined,
    headers: Record<string, string>,
  ): Promise<void> {
    let response: Response;
    try {
      response = await signedRequest(method, key, {
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error(`avatar storage ${method} ${key} timed out after ${timeoutMs}ms`, {
          cause: error,
        });
      }
      throw error;
    }
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      throw new Error(`avatar storage ${method} ${key} failed with status ${response.status}`);
    }
  }

  return {
    async put(key, body, contentType) {
      await request("PUT", key, body, {
        "content-type": contentType,
        "cache-control": AVATAR_CACHE_CONTROL,
      });
    },
    async delete(key) {
      await request("DELETE", key, undefined, {});
    },
    publicUrl(key) {
      return `${config.publicBaseUrl}/${key}`;
    },
  };
}
