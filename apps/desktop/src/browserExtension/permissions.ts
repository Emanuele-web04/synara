import { createHash, randomUUID } from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

export const capabilities = {
  popup: "Let Synara control and close a recently opened popup from this same site",
  record: "Record a video of this tab and save it in the workspace",
  demonstrate: "Observe your clicks on this page without recording typed text",
  scripts:
    "Run page JavaScript with your signed-in access. Scripts can read private data and change your account",
  webmcp: "Run tools supplied by this website with your signed-in access",
  console: "Read console messages that could include private data",
  pdf: "Print this page to a PDF in the workspace",
  emulate: "Change device, location and network settings for this tab",
} as const;
export type Capability = keyof typeof capabilities;
type Choice = "deny" | "once" | "site" | "profile";
export type PermissionPrompt = (request: {
  action: string;
  origin: string;
  profile: string;
  signal: AbortSignal;
}) => Promise<Choice>;

// Only the native prompt can add a grant. Bind it to the current pairing secret,
// so re-pairing even the same profile cannot inherit a previous grant.
export class BrowserPermissions {
  private grants = new Set<string>();
  private reset = new AbortController();
  private pending = false;
  constructor(
    private readonly path: string,
    private readonly prompt?: PermissionPrompt,
  ) {
    try {
      const saved: unknown = JSON.parse(FS.readFileSync(path, "utf8"));
      if (
        Array.isArray(saved) &&
        saved.length <= 512 &&
        saved.every((item) => typeof item === "string")
      )
        this.grants = new Set(saved);
    } catch {
      /* Missing and invalid stores both require fresh consent. */
    }
  }
  get count() {
    return this.grants.size;
  }
  private save(next: Set<string>) {
    FS.mkdirSync(Path.dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = this.path + "." + randomUUID();
    try {
      FS.writeFileSync(tmp, JSON.stringify([...next]), { flag: "wx", mode: 0o600 });
      FS.renameSync(tmp, this.path);
      this.grants = next;
    } finally {
      FS.rmSync(tmp, { force: true });
    }
  }
  clear(profileId?: string) {
    this.reset.abort();
    this.reset = new AbortController();
    const kept = new Set(
      [...this.grants].filter((key) => profileId && !key.startsWith(profileId + "/")),
    );
    if (this.count !== kept.size) this.save(kept);
  }
  async authorize(input: {
    profileId: string;
    profile: string;
    token: string;
    capability: Capability;
    origin: string;
    signal?: AbortSignal | undefined;
    verify: () => Promise<void>;
  }) {
    const { profileId, profile, token, capability, origin, verify } = input;
    if (!token || !/^https?:\/\//u.test(origin)) throw new Error("No paired web origin.");
    const signal = input.signal
      ? AbortSignal.any([input.signal, this.reset.signal])
      : this.reset.signal;
    signal.throwIfAborted();
    const key = (site: string) =>
      profileId +
      "/" +
      createHash("sha256")
        .update(JSON.stringify([token, capability, site]))
        .digest("hex");
    if (this.grants.has(key(origin)) || this.grants.has(key("*"))) {
      await verify();
      signal.throwIfAborted();
      return signal;
    }
    if (!this.prompt || this.pending) throw new Error("Browser permission unavailable.");
    this.pending = true;
    try {
      const choice = await this.prompt({
        action: capabilities[capability],
        profile,
        origin,
        signal,
      });
      signal.throwIfAborted();
      if (!["once", "site", "profile"].includes(choice))
        throw new Error("Browser permission denied.");
      await verify();
      signal.throwIfAborted();
      if (choice !== "once") {
        if (this.count >= 512) throw new Error("Clear saved browser permissions first.");
        this.save(new Set(this.grants).add(key(choice === "profile" ? "*" : origin)));
      }
      return signal;
    } finally {
      this.pending = false;
    }
  }
}
