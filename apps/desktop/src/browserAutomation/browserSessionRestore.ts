// Owns the encrypted browser-partition checkpoint and its clean-quit marker.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants, openSync, closeSync, fsyncSync, unlinkSync, writeFileSync } from "node:fs";
import { access, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { VaultKeyProtection, type VaultKeyStore } from "./vaultKeyProtection";

const Text = Schema.String.check(Schema.isMaxLength(16_384));
const PartitionKey = Schema.Struct({ topLevelSite: Text, hasCrossSiteAncestor: Schema.Boolean });
const Cookie = Schema.Struct({
  name: Text,
  value: Text,
  domain: Text,
  path: Text,
  secure: Schema.Boolean,
  httpOnly: Schema.Boolean,
  session: Schema.Boolean,
  sameSite: Schema.optional(Schema.Literals(["Strict", "Lax", "None"])),
  priority: Schema.Literals(["Low", "Medium", "High"]),
  sourceScheme: Schema.Literals(["Unset", "NonSecure", "Secure"]),
  sourcePort: Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 65535 })),
  partitionKey: Schema.optional(PartitionKey),
  partitionKeyOpaque: Schema.optional(Schema.Boolean),
});
type Cookie = typeof Cookie.Type;
const decodeCookie = Schema.decodeUnknownOption(Cookie);
const Snapshot = Schema.Struct({
  version: Schema.Literal(1),
  domains: Schema.Array(Text).check(Schema.isMaxLength(20_000)),
  cookies: Schema.Array(Cookie).check(Schema.isMaxLength(20_000)),
});
const AAD = Buffer.from("synara-imported-session-restore-v1");
const MAX_BYTES = 16 * 1024 * 1024;

export interface CookieSessionBackend {
  read(): Promise<unknown[]>;
  restore(cookies: Record<string, unknown>[]): Promise<void>;
  onChange(listener: () => void): void;
  dispose(): void;
}

function domainName(domain: string): string {
  return domain.replace(/^\./, "");
}

export function sessionCookieParameters(cookie: Cookie): Record<string, unknown> | null {
  if (!cookie.session || cookie.partitionKeyOpaque || !cookie.path.startsWith("/")) return null;
  const host = domainName(cookie.domain);
  const url = URL.parse(
    `${cookie.secure || cookie.sourceScheme === "Secure" ? "https" : "http"}://${host}/`,
  );
  if (!url || url.hostname !== host || url.username || url.password || url.port) return null;
  if (cookie.partitionKey) {
    const top = URL.parse(cookie.partitionKey.topLevelSite);
    if (
      !top ||
      !["http:", "https:"].includes(top.protocol) ||
      top.origin !== cookie.partitionKey.topLevelSite
    )
      return null;
  }
  // URL-only preserves host-only cookies; domain cookies retain their leading dot.
  return {
    name: cookie.name,
    value: cookie.value,
    url: url.href,
    ...(cookie.domain.startsWith(".") ? { domain: cookie.domain } : {}),
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
    priority: cookie.priority,
    sourceScheme: cookie.sourceScheme,
    sourcePort: cookie.sourcePort,
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
  };
}

/** No snapshot from an unclean run is replayed, including an interrupted logout. */
export class BrowserSessionRestore {
  private keyProtection: VaultKeyProtection | undefined;
  private disposed = false;
  private readonly dirtyPath: string;
  private readonly snapshotPath: string;
  private revision = 0;
  private clean = false;
  private available = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly backend: CookieSessionBackend,
    private readonly store: VaultKeyStore,
  ) {
    this.dirtyPath = join(directory, "active-run");
    this.snapshotPath = join(directory, "sessions.enc");
  }

  private get keys(): VaultKeyProtection {
    if (this.disposed) throw new Error("Browser session restoration is unavailable.");
    return (this.keyProtection ??= new VaultKeyProtection(this.directory, this.store));
  }

  private syncDirectory(): void {
    if (process.platform === "win32") return;
    const fd = openSync(this.directory, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  private invalidate(): void {
    const fd = openSync(
      this.dirtyPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      writeFileSync(fd, "1", { flush: true });
    } finally {
      closeSync(fd);
    }
    this.syncDirectory();
    this.clean = false;
  }

  private async syncDirectoryAsync(): Promise<void> {
    if (process.platform === "win32") return;
    const handle = await open(this.directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  private async pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  // Startup invalidation runs on libuv's threadpool so APFS fsync does not block
  // Electron's main thread while the initial window and backend start.
  private async invalidateAsync(): Promise<void> {
    const handle = await open(
      this.dirtyPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile("1");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await this.syncDirectoryAsync();
    this.clean = false;
  }

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const [interrupted, hasSnapshot] = await Promise.all([
      this.pathExists(this.dirtyPath),
      this.pathExists(this.snapshotPath),
    ]);
    await this.invalidateAsync();
    this.backend.onChange(() => {
      this.revision++;
      if (this.clean) this.invalidate();
    });
    // Defer OS key creation until there are session cookies to protect.
    if (!hasSnapshot) {
      this.available = true;
      return;
    }
    const key = await this.keys.provide();
    key.fill(0);
    if (this.disposed) return;
    this.available = true;
    if (interrupted) {
      await unlink(this.snapshotPath).catch(() => {});
      return;
    }
    let file;
    try {
      file = await open(this.snapshotPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
      throw new Error("Browser session restoration is unavailable.");
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES || stat.size < 28)
        throw new Error("Invalid session snapshot.");
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_BYTES) throw new Error("Invalid session snapshot.");
      const encrypted = buffer.subarray(0, bytesRead);
      const dataKey = await this.keys.provide();
      let plaintext: Buffer | undefined;
      try {
        const decipher = createDecipheriv("aes-256-gcm", dataKey, encrypted.subarray(0, 12));
        decipher.setAAD(AAD);
        decipher.setAuthTag(encrypted.subarray(12, 28));
        plaintext = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
        const snapshot = Schema.decodeUnknownSync(Snapshot)(JSON.parse(plaintext.toString("utf8")));
        const cookies = snapshot.cookies.map(sessionCookieParameters);
        if (cookies.some((cookie) => cookie === null))
          throw new Error("Unsupported session snapshot.");
        if (!this.disposed) await this.backend.restore(cookies as Record<string, unknown>[]);
      } finally {
        dataKey.fill(0);
        plaintext?.fill(0);
      }
    } catch {
      await unlink(this.snapshotPath).catch(() => {});
      throw new Error("Browser session restoration is unavailable.");
    } finally {
      await file.close();
    }
  }

  async rememberImport(domains: readonly string[]): Promise<void> {
    if (!this.available) throw new Error("Secure browser session storage is unavailable.");
    try {
      const key = await this.keys.provide();
      key.fill(0);
    } catch {
      this.available = false;
      throw new Error("Secure browser session storage is unavailable.");
    }
    if (!this.available) throw new Error("Secure browser session storage is unavailable.");
    await this.save(new Set(domains.map(domainName)));
  }

  private save(importedDomains?: ReadonlySet<string>): Promise<void> {
    const operation = this.writing.then(async () => {
      const cookies: Cookie[] = [];
      for (const raw of await this.backend.read()) {
        const decoded = decodeCookie(raw);
        if (Option.isNone(decoded)) {
          if (importedDomains) throw new Error("Unsupported imported cookie metadata.");
          continue;
        }
        const cookie = decoded.value;
        if (!cookie.session || (importedDomains && !importedDomains.has(domainName(cookie.domain))))
          continue;
        // Opaque partition keys cannot be reconstructed. Never broaden a cookie's scope.
        if (!sessionCookieParameters(cookie)) {
          if (importedDomains) throw new Error("Unsupported imported cookie metadata.");
          continue;
        }
        cookies.push(cookie);
      }
      if (!cookies.length && !this.keyProtection) return;
      const domains = [...new Set(cookies.map((cookie) => cookie.domain))];
      const snapshot = { version: 1 as const, domains, cookies };
      if (!Schema.is(Snapshot)(snapshot)) throw new Error("Session snapshot is too large.");
      const plaintext = Buffer.from(JSON.stringify(snapshot));
      if (plaintext.length > MAX_BYTES - 28) throw new Error("Session snapshot is too large.");
      const key = await this.keys.provide();
      const temporary = join(this.directory, `sessions-${randomBytes(16).toString("hex")}.tmp`);
      try {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(AAD);
        const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        await writeFile(temporary, Buffer.concat([iv, cipher.getAuthTag(), data]), {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
        if (this.disposed) return;
        await rename(temporary, this.snapshotPath);
        this.syncDirectory();
      } finally {
        key.fill(0);
        plaintext.fill(0);
        await unlink(temporary).catch(() => {});
      }
    });
    const safeOperation = operation.catch(() => {
      throw new Error("Secure browser session persistence failed.");
    });
    this.writing = safeOperation.catch(() => {});
    return safeOperation;
  }

  async shutdown(): Promise<void> {
    if (this.clean || this.disposed) return;
    try {
      if (!this.available) return;
      this.available = false;
      if (!this.keyProtection && this.revision === 0) return;
      // Direct sign-ins can be the first use of secure storage. A desktop without an
      // OS key store still has Chromium's normal cookie lifetime.
      if (!this.keyProtection && !(await this.store.available())) return;
      if (this.disposed) return;
      const revision = this.revision;
      await this.save();
      if (this.disposed) return;
      if (this.revision !== revision) throw new Error("Browser cookies changed during shutdown.");
      unlinkSync(this.dirtyPath);
      this.syncDirectory();
      this.clean = true;
    } finally {
      // A service worker can still sign out between the checkpoint and Electron quit.
      // Keep the change listener alive until will-quit to invalidate that checkpoint.
      if (this.clean) this.keyProtection?.dispose();
      else this.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.available = false;
    this.disposed = true;
    this.keyProtection?.dispose();
    this.backend.dispose();
  }
}
