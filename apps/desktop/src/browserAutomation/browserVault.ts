import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BrowserAutomationErrorMessages,
  BrowserVaultSettings,
  type BrowserVaultSavePrompt,
  type BrowserVaultSnapshot,
} from "@synara/contracts";
import type { CredentialVault } from "betterwright";
import type { LocalCredentialVault } from "betterwright/vault";
import { Schema } from "effect";
import { VaultKeyProtection, type VaultKeyStore } from "./vaultKeyProtection";

export const BROWSER_VAULT_PROMPT_TTL_MS = 120_000;

const Source = Schema.Literals(["user", "agent"]);
const Preferences = Schema.Struct({
  settings: BrowserVaultSettings,
  sources: Schema.Array(Schema.Struct({ id: Schema.String, source: Source })),
});
type Source = typeof Source.Type;
type Payload = Parameters<LocalCredentialVault["handleRequest"]>[1];
type Action = Parameters<LocalCredentialVault["handleRequest"]>[0];
interface PageOrigin {
  getURL(): string;
  isDestroyed(): boolean;
}

const REDACTED_PASSWORD_PLACEHOLDER = "[REDACTED_PASSWORD]";

function redactPendingSecrets<T>(value: T, secrets: ReadonlySet<string>): T {
  const ordered = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length);
  if (ordered.length === 0) return value;
  const redactText = (text: string): string => {
    let out = text;
    for (const secret of ordered) {
      if (out.includes(secret)) out = out.replaceAll(secret, REDACTED_PASSWORD_PLACEHOLDER);
    }
    return out;
  };
  const seen = new WeakSet<object>();
  const walk = (input: unknown): unknown => {
    if (typeof input === "string") return redactText(input);
    if (input === null || typeof input !== "object") return input;
    if (seen.has(input)) return "[Circular]";
    seen.add(input);
    if (Array.isArray(input)) return input.map(walk);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input)) {
      out[redactText(key)] = walk(item);
    }
    return out;
  };
  return walk(value) as T;
}

export class BrowserVault {
  // Defer loading betterwright/vault (and its tldts trie) until a vault operation actually needs it.
  private vaultInstance: LocalCredentialVault | undefined;
  private vaultPromise: Promise<LocalCredentialVault> | undefined;
  private readonly pendingTrackedSecrets = new Set<string>();
  private readyPromise: Promise<void> | undefined;
  private keyProtection: VaultKeyProtection | undefined;
  private disposed = false;
  private settings: BrowserVaultSettings = { agentUse: true, offerSave: false, autosave: false };
  private readonly sources = new Map<string, Source>();
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<
    string,
    { prompt: BrowserVaultSavePrompt; resolve(choice: "save" | "dismiss"): void }
  >();
  private writing = Promise.resolve();
  private captureError: string | null = null;

  constructor(
    private readonly home: string,
    private readonly keyStore?: VaultKeyStore,
  ) {}

  private ensureReady(): Promise<void> {
    this.readyPromise ??= this.load();
    return this.readyPromise;
  }

  private async getVault(): Promise<LocalCredentialVault> {
    if (this.vaultInstance) return this.vaultInstance;
    this.vaultPromise ??= import("betterwright/vault")
      .then(({ createLocalCredentialVault }) => {
        const vault = createLocalCredentialVault({
          home: this.home,
          keyProvider: () => this.keys.provide(),
        });
        for (const secret of this.pendingTrackedSecrets) {
          vault.trackRedactionSecret(secret);
        }
        this.pendingTrackedSecrets.clear();
        this.vaultInstance = vault;
        return vault;
      })
      .catch((error) => {
        this.vaultPromise = undefined;
        throw error;
      });
    return this.vaultPromise;
  }

  private get keys(): VaultKeyProtection {
    if (this.disposed) throw new Error("Vault closed.");
    // Opening an empty app must not prompt for Keychain access before saving is enabled.
    return (this.keyProtection ??= new VaultKeyProtection(join(this.home, "vault"), this.keyStore));
  }

  private async load(): Promise<void> {
    if (!this.keyProtection && !this.disposed) {
      const vaultDir = join(this.home, "vault");
      const exists = await Promise.all(
        ["key-protection.json", "vault.key", "vault.enc"].map((name) =>
          access(join(vaultDir, name)).then(
            () => true,
            () => false,
          ),
        ),
      );
      if (exists.some(Boolean) && !this.keyProtection && !this.disposed) {
        this.keyProtection = new VaultKeyProtection(vaultDir, this.keyStore);
      }
    }
    let text: string;
    try {
      text = await readFile(join(this.home, "preferences.json"), "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
      throw new Error("Browser vault settings could not be read.");
    }
    const preferences = Schema.decodeUnknownSync(Preferences)(JSON.parse(text));
    this.settings = preferences.settings;
    for (const entry of preferences.sources) this.sources.set(entry.id, entry.source);
  }

  private persist(settings?: BrowserVaultSettings): Promise<void> {
    const write = async () => {
      const text = JSON.stringify({
        settings: settings ?? this.settings,
        sources: [...this.sources].map(([id, source]) => ({ id, source })),
      });
      await mkdir(this.home, { recursive: true, mode: 0o700 });
      const temporary = join(this.home, `preferences-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, text, { mode: 0o600, flag: "wx", flush: true });
        await rename(temporary, join(this.home, "preferences.json"));
        if (settings) this.settings = settings;
      } finally {
        await unlink(temporary).catch(() => {});
      }
    };
    const operation = this.writing.then(write);
    this.writing = operation.catch(() => {});
    return operation;
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async snapshot(): Promise<BrowserVaultSnapshot> {
    await this.ensureReady();
    const protection = (await this.keyProtection?.status()) ?? {
      configured: false,
      locked: true,
      osProtected: false,
    };
    const { credentials, pendingCredentials } = protection.locked
      ? { credentials: [], pendingCredentials: [] }
      : await (await this.getVault()).ownerList({ category: "login" });
    return this.redact({
      protection,
      settings: this.settings,
      logins: [
        ...credentials.map(({ id, origin, username, label, updatedAt }) => ({
          id,
          origin,
          username,
          label,
          updatedAt,
          status: "saved" as const,
          source: this.sources.get(id) ?? ("unknown" as const),
        })),
        ...pendingCredentials.map(({ pendingId, origin, username, label, createdAt, expired }) => ({
          id: pendingId,
          origin,
          username,
          label,
          updatedAt: createdAt,
          status: expired ? ("expired" as const) : ("pending" as const),
          source: this.sources.get(pendingId) ?? ("unknown" as const),
        })),
      ],
      pending: [...this.pending.values()].map(({ prompt }) => prompt),
      error: this.captureError,
    } satisfies BrowserVaultSnapshot);
  }

  async setupMaster(password: string): Promise<void> {
    await this.ensureReady();
    await this.keys.setup(password);
    this.changed();
  }

  async unlock(password: string): Promise<void> {
    await this.keys.authenticate(password);
    this.changed();
  }

  async lock(): Promise<void> {
    await this.keys.lock();
    this.dismissPrompts();
    this.changed();
  }

  async reveal(input: {
    id: string;
    password: string;
  }): Promise<{ password: string; expiresAt: number }> {
    await this.ensureReady();
    await this.keys.authenticate(input.password);
    const vault = await this.getVault();
    const record = await vault.ownerReveal(input.id);
    if (record.category !== "login" || record.secret == null)
      throw new Error("No saved password exists for this login.");
    vault.trackRedactionSecret(record.secret);
    return { password: record.secret, expiresAt: Date.now() + 20_000 };
  }

  async configure(input: BrowserVaultSettings): Promise<BrowserVaultSnapshot> {
    await this.ensureReady();
    const settings = Schema.decodeUnknownSync(BrowserVaultSettings)(input);
    if (settings.autosave && !settings.offerSave)
      throw new Error("Enable password saving before autosave.");
    await this.persist(settings);
    if (settings.offerSave) await this.keys.status();
    if (!settings.offerSave) this.dismissPrompts();
    this.changed();
    return this.snapshot();
  }

  async remove(id: string): Promise<BrowserVaultSnapshot> {
    await this.ensureReady();
    await (await this.getVault()).ownerRemove(id);
    this.sources.delete(id);
    await this.persist();
    this.changed();
    return this.snapshot();
  }

  private async request(action: Action, payload: Payload, origin: string, source: Source) {
    const result = await (
      await this.getVault()
    ).handleRequest(action, { ...payload, matchMode: "exact-origin" }, origin);
    if (
      ["save", "update", "commit"].includes(action) &&
      result &&
      typeof result === "object" &&
      "id" in result &&
      typeof result.id === "string"
    ) {
      this.sources.set(result.id, source);
      try {
        await this.persist();
      } catch (error) {
        this.changed();
        throw error;
      }
    }
    if (
      action === "generate" &&
      result &&
      typeof result === "object" &&
      "pendingId" in result &&
      typeof result.pendingId === "string"
    ) {
      this.sources.set(result.pendingId, source);
      await this.persist();
    }
    if (!["list", "list-pending", "fill"].includes(action)) this.changed();
    return result;
  }

  agentAdapter(page: PageOrigin, signal: AbortSignal): CredentialVault {
    const assertOrigin = (origin: string) => {
      signal.throwIfAborted();
      if (!this.settings.agentUse || page.isDestroyed())
        throw new Error("Saved login use is unavailable.");
      const current = new URL(page.getURL());
      if (!["https:", "http:"].includes(current.protocol) || current.origin !== origin)
        throw new Error("Saved login does not match this page origin.");
    };
    return {
      handleRequest: async (action, payload, origin) => {
        await this.ensureReady();
        assertOrigin(origin);
        // Agent code can read and transform anything filled into its page, even
        // across worker restarts. Never give this adapter a secret-bearing action.
        if (action !== "list" && action !== "list-pending") {
          throw new Error(BrowserAutomationErrorMessages.BrowserCredentialUseUnavailable);
        }
        const result = await this.request(action, payload, origin, "agent");
        assertOrigin(origin);
        return result;
      },
      redact: (value) => this.redact(value),
    };
  }

  redact<T>(value: T): T {
    if (this.vaultInstance) return this.vaultInstance.redact(value);
    if (this.pendingTrackedSecrets.size === 0) return value;
    return redactPendingSecrets(value, this.pendingTrackedSecrets);
  }

  trackSecret(secret: string): void {
    if (this.vaultInstance) {
      this.vaultInstance.trackRedactionSecret(secret);
      return;
    }
    if (secret) this.pendingTrackedSecrets.add(secret);
  }

  async shouldOfferSave(input: {
    origin: string;
    username: string;
    password: string;
  }): Promise<boolean> {
    await this.ensureReady();
    if (!this.settings.offerSave || (await this.keys.status()).locked) return false;
    const vault = await this.getVault();
    const { credentials } = await vault.ownerList({ category: "login" });
    const existing = credentials.find(
      (entry) => entry.origin === input.origin && entry.username === input.username,
    );
    if (!existing) return true;
    const filled = await vault.handleRequest("fill", { id: existing.id }, input.origin);
    return !(
      filled &&
      typeof filled === "object" &&
      "secret" in filled &&
      filled.secret === input.password
    );
  }

  reportCaptureFailure(): void {
    if (this.captureError) return;
    this.captureError = "Password saving is unavailable. Reopen the browser and try again.";
    this.changed();
  }

  reportCaptureReady(): void {
    if (!this.captureError) return;
    this.captureError = null;
    this.changed();
  }

  async saveCaptured(origin: string, payload: Payload, source: Source): Promise<void> {
    await this.ensureReady();
    if (!this.settings.offerSave) return;
    await this.request("save", payload, origin, source);
  }

  async askSave(input: Omit<BrowserVaultSavePrompt, "id">): Promise<"save" | "dismiss"> {
    await this.ensureReady();
    if (!this.settings.offerSave) return "dismiss";
    if (this.settings.autosave) return "save";
    if (this.pending.size >= 8) return "dismiss";
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.respond({ id, save: false }),
        BROWSER_VAULT_PROMPT_TTL_MS,
      );
      this.pending.set(id, {
        prompt: { ...input, id },
        resolve: (choice) => {
          clearTimeout(timer);
          resolve(choice);
        },
      });
      this.changed();
    });
  }

  respond(input: { id: string; save: boolean }): void {
    const pending = this.pending.get(input.id);
    if (!pending) return;
    this.pending.delete(input.id);
    pending.resolve(input.save && this.settings.offerSave ? "save" : "dismiss");
    this.changed();
  }

  private dismissPrompts(): void {
    for (const id of this.pending.keys()) this.respond({ id, save: false });
  }

  dispose(): void {
    this.disposed = true;
    this.keyProtection?.dispose();
    this.dismissPrompts();
    this.listeners.clear();
  }
}
