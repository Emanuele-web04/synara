import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import nodePath from "node:path";

import { execProcessFile } from "@synara/shared/processRuntime";

import type { ProviderUsageContext } from "../types";

const SEALED_MARK = "cursor-safe-storage:";
const SEALED_V1_PREFIX = "cursor-safe-storage:v1:";
const OS_CRYPT_SALT = "saltysalt";
const OS_CRYPT_ITERATIONS = 1003;
const OS_CRYPT_IV = Buffer.alloc(16, 0x20);
const MAX_TOKEN_LENGTH = 8192;
const TOKENISH = /^[\x21-\x7e]+$/u;

export function isCursorSafeStorageValue(value: string): boolean {
  if (value.startsWith(SEALED_MARK)) {
    return true;
  }
  return (value.startsWith("v10") || value.startsWith("v11")) && !TOKENISH.test(value);
}

function readCursorSafeStorageKey(
  ctx: Pick<ProviderUsageContext, "platform" | "homeDir" | "env">,
): Promise<string | null> {
  if (ctx.platform !== "darwin") {
    return Promise.resolve(null);
  }
  const executable = "/usr/bin/security";
  const args = ["find-generic-password", "-s", "Cursor Safe Storage", "-a", "Cursor", "-w"];
  return new Promise<string | null>((resolve) => {
    const child = execProcessFile(
      executable,
      args,
      {
        env: { HOME: ctx.homeDir, PATH: "/usr/bin:/bin" },
        cwd: nodePath.parse(executable).root || undefined,
        encoding: "utf8",
        timeout: 3_000,
        killSignal: "SIGKILL",
        maxBuffer: 4_096,
        platform: ctx.platform,
      },
      (error, stdout) => {
        // Never propagate child errors: they can contain stdout/stderr and therefore the key.
        resolve(error ? null : stdout.trim());
      },
    );
    child.stdin?.end();
  }).catch(() => null);
}

function cursorSafeStorageCiphertext(stored: string): Buffer | null {
  if (!stored.startsWith(SEALED_V1_PREFIX)) {
    return null;
  }
  const encoded = stored.slice(SEALED_V1_PREFIX.length);
  if (encoded.length > Math.ceil((MAX_TOKEN_LENGTH + 16 + 3) / 3) * 4) {
    return null;
  }
  let blob: Buffer;
  try {
    blob = Buffer.from(encoded, "base64");
    if (blob.length === 0 || blob.toString("base64") !== encoded) {
      return null;
    }
  } catch {
    return null;
  }
  const ciphertext = blob.subarray(3);
  if (
    !blob.subarray(0, 3).equals(Buffer.from("v10", "ascii")) ||
    ciphertext.length < 16 ||
    ciphertext.length % 16 !== 0
  ) {
    return null;
  }
  return ciphertext;
}

function decryptCursorSafeStorageToken(ciphertext: Buffer, password: string): string | null {
  const key = pbkdf2Sync(password, OS_CRYPT_SALT, OS_CRYPT_ITERATIONS, 16, "sha1");
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, OS_CRYPT_IV);
    const text = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return text.length <= MAX_TOKEN_LENGTH && TOKENISH.test(text) ? text : null;
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}

export async function unsealCursorSafeStorageValue(
  ctx: Pick<ProviderUsageContext, "platform" | "homeDir" | "env" | "isolateCredentials">,
  stored: string,
): Promise<string | null> {
  if (ctx.platform !== "darwin" || ctx.isolateCredentials) {
    return null;
  }
  const ciphertext = cursorSafeStorageCiphertext(stored);
  if (!ciphertext) {
    return null;
  }
  const password = await readCursorSafeStorageKey(ctx);
  if (!password) {
    return null;
  }
  return decryptCursorSafeStorageToken(ciphertext, password);
}
