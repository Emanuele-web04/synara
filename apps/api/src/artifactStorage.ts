import { ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts";
import { isArtifactObjectKey } from "./artifactObject";
import { createSignedS3Request, type S3Fetch } from "./avatarStorage";
import { assertArtifactStorageConfig, type ArtifactStorageConfig } from "./config";

export interface ArtifactStorage {
  put(key: string, html: string): Promise<void>;
  get(key: string): Promise<string>;
  delete(key: string): Promise<void>;
}

const ARTIFACT_STORAGE_TIMEOUT_MS = 10_000;

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

async function readHtml(response: Response, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get("content-length")) > ARTIFACT_MAX_HTML_BYTES) {
    discardBody(response);
    throw new Error("artifact storage GET exceeds the HTML size limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  // The digest covers all bytes, including a leading UTF-8 BOM if present.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts: string[] = [];
  let bytes = 0;
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        parts.push(decoder.decode());
        break;
      }
      bytes += value.byteLength;
      if (bytes > ARTIFACT_MAX_HTML_BYTES) break;
      parts.push(decoder.decode(value, { stream: true }));
    }
  } catch {
    throw new Error(
      signal.aborted ? "artifact storage GET timed out" : "artifact storage GET body is invalid",
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
  if (signal.aborted) throw new Error("artifact storage GET timed out");
  if (bytes > ARTIFACT_MAX_HTML_BYTES) {
    throw new Error("artifact storage GET exceeds the HTML size limit");
  }
  return parts.join("");
}

export function createArtifactStorage(
  config: ArtifactStorageConfig,
  fetchFn: S3Fetch = fetch,
  timeoutMs: number = ARTIFACT_STORAGE_TIMEOUT_MS,
): ArtifactStorage {
  assertArtifactStorageConfig(config);
  const signedRequest = createSignedS3Request({ ...config, region: "auto" }, fetchFn);

  async function request(method: "PUT" | "GET" | "DELETE", key: string, body?: Uint8Array) {
    if (!isArtifactObjectKey(key)) throw new Error("invalid artifact object key");
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await signedRequest(method, key, {
        ...(body !== undefined
          ? {
              body,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "private, no-store",
              },
            }
          : {}),
        redirect: "error",
        signal,
      });
    } catch {
      // Transport failures may include the destination, credentials, or object key.
      throw new Error(
        `artifact storage ${method} ${signal.aborted ? "timed out" : "request failed"}`,
      );
    }
    if (signal.aborted) {
      discardBody(response);
      throw new Error(`artifact storage ${method} timed out`);
    }
    const success =
      method === "GET"
        ? response.status === 200
        : response.ok || (method === "DELETE" && response.status === 404);
    if (!success) {
      discardBody(response);
      throw new Error(`artifact storage ${method} failed with status ${response.status}`);
    }
    if (method === "GET") return readHtml(response, signal);
    discardBody(response);
    return "";
  }

  return {
    async put(key, html) {
      if (Buffer.byteLength(html) > ARTIFACT_MAX_HTML_BYTES) {
        throw new Error("artifact storage PUT exceeds the HTML size limit");
      }
      await request("PUT", key, new TextEncoder().encode(html));
    },
    get(key) {
      return request("GET", key);
    },
    async delete(key) {
      await request("DELETE", key);
    },
  };
}
