import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTemporarySecretFiles,
  MAX_SECRET_FILES,
  SECRET_FILE_TTL_MS,
} from "./TemporarySecretFiles.ts";

let stateDir: string;
let directory: string;
let files: Awaited<ReturnType<typeof createTemporarySecretFiles>>;
const input = {
  value: "  fake-密碼\n ",
  signal: new AbortController().signal,
};

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-secret-test-"));
  directory = path.join(stateDir, "secret-requests");
  files = await createTemporarySecretFiles(stateDir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  try {
    await files.close();
  } finally {
    await fs.rm(stateDir, { recursive: true, force: true });
  }
});

function interceptWrite(write: (bytes: Buffer) => Promise<void>) {
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    vi.spyOn(handle, "writeFile").mockImplementationOnce(async (data) => {
      if (!Buffer.isBuffer(data)) throw new Error("Expected a buffer");
      await handle.write(data);
      await write(data);
    });
    return handle;
  });
}

describe("TemporarySecretFiles", () => {
  it("writes distinct private files and preserves approved values across shutdown", async () => {
    const first = await files.write(input);
    const second = await files.write(input);
    expect(path.dirname(first)).toBe(directory);
    expect(path.basename(first)).toMatch(/^secret-\d{13}-[0-9a-f]{32}\.tmp$/);
    expect(await fs.readFile(first, "utf8")).toBe(input.value);
    if (process.platform !== "win32") {
      expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(first)).mode & 0o777).toBe(0o600);
    }
    await files.remove(first);
    await files.close();
    expect(existsSync(first)).toBe(false);
    expect(await fs.readFile(second, "utf8")).toBe(input.value);
    await expect(files.write(input)).rejects.toThrow("Could not write");
  });

  it.each(["abort", "shutdown"])(
    "waits for a write interrupted by %s and clears the buffer",
    async (reason) => {
      const controller = new AbortController();
      const started = Promise.withResolvers<Buffer>();
      const resume = Promise.withResolvers<void>();
      interceptWrite(async (bytes) => {
        started.resolve(bytes);
        await resume.promise;
      });
      const result = expect(files.write({ ...input, signal: controller.signal })).rejects.toThrow(
        "Could not write",
      );
      const bytes = await started.promise;
      const cleanup =
        reason === "shutdown" ? files.close() : controller.abort(new Error(input.value));
      resume.resolve();
      await Promise.all([result, cleanup]);
      expect(await fs.readdir(directory)).toEqual([]);
      expect(bytes).toEqual(Buffer.alloc(bytes.length));
    },
  );

  it("redacts a partial write error and permits another attempt", async () => {
    interceptWrite(async () => {
      throw new Error(input.value + directory);
    });
    await expect(files.write(input)).rejects.toThrow(
      /^Could not write the temporary secret file\.$/,
    );
    expect(await fs.readdir(directory)).toEqual([]);
    expect(await fs.readFile(await files.write(input), "utf8")).toBe(input.value);
  });

  it("restores only the remaining 24-hour lifetime, independent of file touches", async () => {
    vi.useFakeTimers();
    const first = await files.write(input);
    await vi.advanceTimersByTimeAsync(23 * 60 * 60_000);
    const next = await files.write({ ...input, value: "second-value" });
    await files.close();
    await fs.utimes(first, new Date(), new Date());
    const restored = vi.fn();
    files = await createTemporarySecretFiles(stateDir, restored);
    expect(restored).toHaveBeenCalledTimes(2);
    expect(restored).toHaveBeenCalledWith(input.value, 60 * 60_000);
    expect(restored).toHaveBeenCalledWith("second-value", 24 * 60 * 60_000);
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 1);
    expect(existsSync(first)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(existsSync(first)).toBe(false));
    expect(existsSync(next)).toBe(true);
  });

  it("cleans files that expired offline before restoring any values", async () => {
    vi.useFakeTimers();
    const expired = await files.write(input);
    await files.close();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(existsSync(expired)).toBe(true);
    const restored = vi.fn();
    files = await createTemporarySecretFiles(stateDir, restored);
    expect(restored).not.toHaveBeenCalled();
    expect(existsSync(expired)).toBe(false);
  });

  it("retries a transient cleanup failure without removing a replacement file", async () => {
    vi.useFakeTimers();
    const first = await files.write(input);
    const next = await files.write(input);
    vi.spyOn(fs, "unlink")
      .mockRejectedValueOnce(new Error(input.value))
      .mockRejectedValueOnce(new Error(input.value));
    await expect(files.remove(first)).rejects.toThrow(
      /^Could not remove the temporary secret file\.$/,
    );
    await expect(files.remove(next)).rejects.toThrow("Could not remove");
    await fs.rename(next, path.join(directory, "moved"));
    await fs.writeFile(next, "unrelated");
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(existsSync(first)).toBe(false));
    await files.close();
    expect(await fs.readFile(next, "utf8")).toBe("unrelated");
  });

  it("does not restore or delete a file swapped between inspection and open", async () => {
    const first = await files.write(input);
    await files.close();
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      await fs.rename(first, path.join(directory, "moved"));
      await fs.writeFile(first, "unrelated", { mode: 0o600 });
      return open(...args);
    });
    const restored = vi.fn();
    files = await createTemporarySecretFiles(stateDir, restored);
    expect(restored).not.toHaveBeenCalled();
    expect(await fs.readFile(first, "utf8")).toBe("unrelated");
  });

  it("retries failed boot cleanup of an interrupted write", async () => {
    vi.useFakeTimers();
    await files.close();
    await fs.mkdir(directory, { mode: 0o700 });
    const staging = path.join(directory, "secret-" + "a".repeat(32) + ".tmp");
    await fs.writeFile(staging, input.value, { mode: 0o600 });
    vi.spyOn(fs, "unlink").mockRejectedValueOnce(new Error(input.value));
    const restored = vi.fn();
    files = await createTemporarySecretFiles(stateDir, restored);
    expect(restored).not.toHaveBeenCalled();
    expect(existsSync(staging)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(existsSync(staging)).toBe(false));
  });

  it("bounds simultaneous files and allows another write after cleanup", async () => {
    const paths = await Promise.all(
      Array.from({ length: MAX_SECRET_FILES }, () => files.write(input)),
    );
    await expect(files.write(input)).rejects.toThrow("Could not write");
    await files.remove(paths[0]!);
    expect(await fs.readFile(await files.write(input), "utf8")).toBe(input.value);
  });

  it("does not re-register oversized, linked or excessively long-lived files", async () => {
    const large = await files.write(input);
    const linked = await files.write(input);
    const future = await files.write(input);
    await files.close();
    await fs.truncate(large, 100_000);
    await fs.link(linked, path.join(directory, "external"));
    const invalid = path.join(
      directory,
      `secret-${Date.now() + 2 * SECRET_FILE_TTL_MS}-${"f".repeat(32)}.tmp`,
    );
    await fs.rename(future, invalid);
    const restored = vi.fn();
    files = await createTemporarySecretFiles(stateDir, restored);
    expect(restored).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual(["external"]);
    expect(await fs.readFile(path.join(directory, "external"), "utf8")).toBe(input.value);
  });

  it.skipIf(process.platform === "win32")(
    "ignores symlinks and refuses to restore files with broad permissions",
    async () => {
      const broad = await files.write(input);
      const link = await files.write(input);
      await files.close();
      await fs.chmod(broad, 0o644);
      const target = path.join(directory, "target");
      await fs.rename(link, target);
      await fs.symlink(target, link);
      const restored = vi.fn();
      files = await createTemporarySecretFiles(stateDir, restored);
      expect(restored).not.toHaveBeenCalled();
      expect(await fs.readFile(link, "utf8")).toBe(input.value);
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    },
  );

  it("does not remove a pre-existing entry after a failed exclusive open", async () => {
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementationOnce(async (name, flags, mode) => {
      await fs.writeFile(name, "unrelated");
      return open(name, flags, mode);
    });
    await expect(files.write(input)).rejects.toThrow("Could not write");
    const [name] = await fs.readdir(directory);
    const existing = path.join(directory, name!);
    await files.remove(existing);
    await files.close();
    expect(await fs.readFile(existing, "utf8")).toBe("unrelated");
  });

  it("only cleans regular files with service-generated names on startup", async () => {
    await files.close();
    const stale = "secret-" + "a".repeat(32) + ".tmp";
    const folder = "secret-" + "b".repeat(32) + ".tmp";
    expect(existsSync(directory)).toBe(false);
    await fs.mkdir(directory, { mode: 0o700 });
    await fs.writeFile(path.join(directory, stale), "stale");
    await fs.mkdir(path.join(directory, folder));
    await fs.writeFile(path.join(directory, "keep"), "unrelated");
    files = await createTemporarySecretFiles(stateDir);
    expect((await fs.readdir(directory)).toSorted()).toEqual(["keep", folder]);
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symlinked directory at startup and before a write",
    async () => {
      const target = path.join(stateDir, "other");
      await fs.mkdir(target, { mode: 0o700 });
      await fs.symlink(target, directory);
      await expect(createTemporarySecretFiles(stateDir)).rejects.toThrow("Could not prepare");
      await expect(files.write(input)).rejects.toThrow("Could not write");
      expect(await fs.readdir(target)).toEqual([]);
    },
  );
});
