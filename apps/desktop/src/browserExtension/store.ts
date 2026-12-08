// FILE: browserExtension/store.ts
// Purpose: Durable pairing state for the Synara Browser relay: each browser's token
//          and the pending single-use pairing codes. Written 0600, whole-file, atomically.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as Path from "node:path";

export interface BrowserPairingRecord {
  readonly token: string;
  readonly pairedAt: string;
  readonly name?: string;
  readonly profileName?: string;
  readonly lastSeenAt?: string;
}

export interface PendingPairingCode {
  /** PBKDF2-SHA256 hex of the code the user typed; the code itself is never stored. */
  readonly key: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface PairingState {
  readonly version: 1;
  readonly browsers: Readonly<Record<string, BrowserPairingRecord>>;
  readonly pendingCodes: readonly PendingPairingCode[];
  readonly failures: number;
}

const EMPTY: PairingState = { version: 1, browsers: {}, pendingCodes: [], failures: 0 };

function parseState(raw: unknown): PairingState {
  if (typeof raw !== "object" || raw === null) return EMPTY;
  const value = raw as Record<string, unknown>;
  const browsers: Record<string, BrowserPairingRecord> = {};
  if (typeof value.browsers === "object" && value.browsers !== null) {
    for (const [key, entry] of Object.entries(value.browsers as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.token !== "string" || typeof record.pairedAt !== "string") continue;
      browsers[key] = {
        token: record.token,
        pairedAt: record.pairedAt,
        ...(typeof record.name === "string" ? { name: record.name } : {}),
        ...(typeof record.profileName === "string" ? { profileName: record.profileName } : {}),
        ...(typeof record.lastSeenAt === "string" ? { lastSeenAt: record.lastSeenAt } : {}),
      };
    }
  }
  const pendingCodes: PendingPairingCode[] = [];
  if (Array.isArray(value.pendingCodes)) {
    for (const entry of value.pendingCodes) {
      if (typeof entry !== "object" || entry === null) continue;
      const code = entry as Record<string, unknown>;
      if (
        typeof code.key === "string" &&
        typeof code.createdAt === "number" &&
        typeof code.expiresAt === "number"
      ) {
        pendingCodes.push({ key: code.key, createdAt: code.createdAt, expiresAt: code.expiresAt });
      }
    }
  }
  return {
    version: 1,
    browsers,
    pendingCodes,
    failures: typeof value.failures === "number" ? value.failures : 0,
  };
}

/**
 * One JSON file holding every pairing decision. A whole-file replace behind a
 * rename keeps a crash from leaving a half-written token file, and the 0600 mode
 * keeps another local account from reading tokens.
 */
export class PairingStore {
  constructor(
    private readonly file: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get path(): string {
    return this.file;
  }

  read(): PairingState {
    let raw: string;
    try {
      raw = FS.readFileSync(this.file, "utf8");
    } catch {
      return EMPTY;
    }
    try {
      return parseState(JSON.parse(raw) as unknown);
    } catch {
      return EMPTY;
    }
  }

  /** Drops expired codes and persists the change when anything was dropped. */
  prune(): PairingState {
    const state = this.read();
    const now = this.now();
    const live = state.pendingCodes.filter((code) => code.expiresAt > now);
    if (live.length === state.pendingCodes.length) return state;
    return this.write({ ...state, pendingCodes: live });
  }

  update(mutate: (state: PairingState) => PairingState): PairingState {
    return this.write(mutate(this.prune()));
  }

  private write(next: PairingState): PairingState {
    const directory = Path.dirname(this.file);
    FS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    FS.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    FS.renameSync(temporary, this.file);
    try {
      FS.chmodSync(this.file, 0o600);
    } catch {
      /* A filesystem without modes still holds a private-path token file. */
    }
    return next;
  }
}
