// FILE: browserExtension/settings.ts
// Purpose: The person's Synara Browser settings that the relay enforces: idle tab
//          cleanup and the per-site allow/deny list. Stored beside the pairings,
//          written 0600, defaults applied when absent.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as Path from "node:path";

import type { DesktopBrowserExtensionSettings as BrowserExtensionSettings } from "@synara/contracts";
import { validProfileId } from "./wire.ts";

export type { BrowserExtensionSettings };

export const DEFAULT_SETTINGS: BrowserExtensionSettings = {
  idleMinutes: 30,
  blockedHosts: [],
  allowedHosts: [],
};

const MAX_HOSTS = 500;

function hosts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_HOSTS) {
    throw new Error("Enter at most 500 sites per list.");
  }
  const out = new Set<string>();
  for (const entry of value) {
    const host = typeof entry === "string" ? entry.trim().toLowerCase() : "";
    if (host === "*") {
      out.add(host);
      continue;
    }
    const wildcard = host.startsWith("*.");
    const name = wildcard ? host.slice(2) : host;
    if (
      !name ||
      name.length > 253 ||
      /[\\/?#@%\s*]/u.test(name) ||
      (name.startsWith("[") ? !name.endsWith("]") : name.includes(":"))
    ) {
      throw new Error("Enter a hostname without a scheme, path or port.");
    }
    const canonical = new URL(`https://${name}`).hostname.replace(/\.$/u, "");
    if (!canonical || canonical.includes("..") || canonical.startsWith(".")) {
      throw new Error("Invalid hostname.");
    }
    out.add(wildcard ? `*.${canonical}` : canonical);
  }
  return [...out];
}

export function normalizeSettings(raw: unknown): BrowserExtensionSettings {
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const idle = value.idleMinutes;
  const preferred = value.preferredProfileId;
  if (preferred != null && !validProfileId(preferred)) throw new Error("Invalid profile.");
  const names = value.profileNames;
  if (names != null && (typeof names !== "object" || Array.isArray(names)))
    throw new Error("Invalid profile labels.");
  const labels = Object.entries(names ?? {})
    .filter(([id, name]) => validProfileId(id) && typeof name === "string" && name.trim())
    .map(([id, name]) => [id, String(name).trim().slice(0, 64)]);

  return {
    ...(preferred ? { preferredProfileId: preferred } : {}),
    ...(labels.length ? { profileNames: Object.fromEntries(labels) } : {}),
    idleMinutes:
      typeof idle === "number" && Number.isFinite(idle) && idle >= 0
        ? Math.min(24 * 60, Math.floor(idle))
        : DEFAULT_SETTINGS.idleMinutes,
    blockedHosts: hosts(value.blockedHosts),
    allowedHosts: hosts(value.allowedHosts),
  };
}

/** `example.com` also covers `www.example.com` and `a.b.example.com`. */
export function hostMatches(rule: string, host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/u, "");
  const canonicalRule = rule.replace(/\.$/u, "");
  if (canonicalRule === "*") return true;
  if (canonicalRule.startsWith("*.")) return normalized.endsWith(canonicalRule.slice(1));
  return normalized === canonicalRule || normalized.endsWith(`.${canonicalRule}`);
}

export type SiteDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export function decideSite(settings: BrowserExtensionSettings, url: string): SiteDecision {
  let host: string;
  try {
    const parsed = new URL(url);
    if (url !== "about:blank" && parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { allowed: false, reason: "Synara Browser only controls web pages and about:blank." };
    }
    if (parsed.username || parsed.password) {
      return { allowed: false, reason: "Remove the credentials from the web address." };
    }
    host = parsed.hostname;
    if (host.includes("..") || host.startsWith("."))
      return { allowed: false, reason: "Invalid hostname." };
  } catch {
    return { allowed: false, reason: "That is not an address this browser can open." };
  }
  if (settings.blockedHosts.some((rule) => hostMatches(rule, host))) {
    return { allowed: false, reason: `${host} is blocked in Synara Browser settings.` };
  }
  if (
    settings.allowedHosts.length > 0 &&
    !settings.allowedHosts.some((rule) => hostMatches(rule, host))
  ) {
    return {
      allowed: false,
      reason: `${host} is not on the allowed list in Synara Browser settings.`,
    };
  }
  return { allowed: true };
}

export class SettingsStore {
  constructor(
    private readonly file: string,
    private current: BrowserExtensionSettings = DEFAULT_SETTINGS,
  ) {}

  load(): BrowserExtensionSettings {
    try {
      this.current = normalizeSettings(JSON.parse(FS.readFileSync(this.file, "utf8")) as unknown);
    } catch (error) {
      // A missing first-run file is normal. Corrupt settings must never enable every site.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.current = { ...DEFAULT_SETTINGS, blockedHosts: ["*"] };
      }
    }
    return this.current;
  }

  get(): BrowserExtensionSettings {
    return this.current;
  }

  update(patch: unknown): BrowserExtensionSettings {
    const value =
      typeof patch === "object" && patch !== null ? (patch as Record<string, unknown>) : {};
    const next = normalizeSettings({
      ...this.current,
      ...(value.preferredProfileId === undefined
        ? {}
        : { preferredProfileId: value.preferredProfileId }),
      ...(value.profileNames === undefined
        ? {}
        : {
            profileNames: {
              ...this.current.profileNames,
              ...(value.profileNames as Record<string, string>),
            },
          }),
      ...(value.idleMinutes === undefined ? {} : { idleMinutes: value.idleMinutes }),
      ...(value.blockedHosts === undefined ? {} : { blockedHosts: value.blockedHosts }),
      ...(value.allowedHosts === undefined ? {} : { allowedHosts: value.allowedHosts }),
    });
    FS.mkdirSync(Path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    FS.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    FS.renameSync(temporary, this.file);
    this.current = next;
    return next;
  }
}
