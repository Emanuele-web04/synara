// FILE: providerSignInOutput.ts
// Purpose: Reads what a provider CLI's login printed, so the sign-in window can offer the
//          login link and the code field itself instead of showing a raw terminal.
// Layer: Web domain helper (no React, no I/O)
// Exports: stripTerminalControl, parseProviderSignInOutput, readProviderSignInCode

import type { ProviderKind } from "@synara/contracts";

export interface ProviderSignInOutput {
  /** The sign-in page the CLI opened, when it printed one. */
  readonly url: string | null;
  /** The CLI is waiting for a code the browser shows after approval. */
  readonly asksForCode: boolean;
}

// CSI and OSC sequences, then any other lone escape. Login output is plain text with
// colors and cursor moves; nothing here needs a full terminal emulator.
const CONTROL_SEQUENCE = new RegExp(
  [
    "\\u001B\\[[0-?]*[ -/]*[@-~]",
    "\\u001B\\][^\\u0007\\u001B]*(?:\\u0007|\\u001B\\\\)",
    "\\u001B[@-Z\\\\-_]",
  ].join("|"),
  "g",
);
const URL_START = /https?:\/\//g;
const URL_CHARACTERS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
const CODE_PROMPT = /\b(?:paste|enter)\b[^\n]{0,60}\bcode\b/i;

// `agy login` sends the browser to Google's consent page. When agy cannot open a browser it
// lands on agy's callback page, which shows the code to paste; otherwise it reports back to
// agy's own loopback server. Nothing else agy prints is a page worth opening.
const AGY_SIGN_IN_ORIGIN = "https://accounts.google.com";
const AGY_SIGN_IN_PATHS = new Set(["/o/oauth2/auth", "/o/oauth2/v2/auth"]);
const AGY_CALLBACK = "https://antigravity.google/oauth-callback";
const AGY_LOOPBACK_CALLBACK_PATH = "/auth/callback";

function isAgyRedirect(value: string | null): boolean {
  if (value === AGY_CALLBACK) return true;
  if (value === null) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      LOCAL_HOSTS.has(url.hostname) &&
      url.pathname === AGY_LOOPBACK_CALLBACK_PATH &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
// agy reads one line; anything longer than a URL could be is not an answer.
const MAX_CODE_CHARACTERS = 16_384;

function singleSearchParam(url: URL, name: string): string | null {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? (values[0] ?? null) : null;
}

function isAgySignInUrl(url: URL): boolean {
  return (
    url.origin === AGY_SIGN_IN_ORIGIN &&
    AGY_SIGN_IN_PATHS.has(url.pathname) &&
    !url.username &&
    !url.password &&
    !url.hash &&
    singleSearchParam(url, "response_type") === "code" &&
    isAgyRedirect(singleSearchParam(url, "redirect_uri"))
  );
}

/** Which printed links a provider's login may offer as its sign-in page. */
const SIGN_IN_URL_FILTERS: Partial<Record<ProviderKind, (url: URL) => boolean>> = {
  antigravity: isAgySignInUrl,
};

/** agy takes the bare code, or the address of its callback page with the code in it. */
function readAgyCode(pasted: string): string | null {
  let url: URL;
  try {
    url = new URL(pasted);
  } catch {
    // A bare code has no spaces.
    return /\s/.test(pasted) ? null : pasted;
  }
  return `${url.origin}${url.pathname}` === AGY_CALLBACK && url.searchParams.get("code")
    ? pasted
    : null;
}

const CODE_READERS: Partial<Record<ProviderKind, (pasted: string) => string | null>> = {
  antigravity: readAgyCode,
};

/**
 * The one line to type into the login for what the user pasted, or null when it cannot
 * be an answer. Control characters would act as keystrokes in the login's terminal.
 */
export function readProviderSignInCode(provider: ProviderKind, pasted: string): string | null {
  const value = pasted.trim();
  if (
    value.length === 0 ||
    value.length > MAX_CODE_CHARACTERS ||
    [...value].some((character) => character < " " || character === "\u007F")
  ) {
    return null;
  }
  const read = CODE_READERS[provider];
  return read ? read(value) : value;
}

export function stripTerminalControl(raw: string): string {
  return raw.replace(CONTROL_SEQUENCE, "").replaceAll("\r", "");
}

/**
 * A link starting at `start`, rejoined across hard wraps: CLIs that lay their output out
 * themselves break a long link at the terminal width, so following lines made only of link
 * characters belong to it. A blank line or a line with spaces ends it.
 */
function readWrappedUrl(lines: readonly string[], lineIndex: number, start: number): string {
  let url = (lines[lineIndex] ?? "").slice(start).split(/\s/)[0] ?? "";
  // Only a line the link ran to the end of can continue on the next one.
  if ((lines[lineIndex] ?? "").slice(start) !== url) return url;
  for (let next = lineIndex + 1; next < lines.length; next += 1) {
    const line = lines[next] ?? "";
    if (line.length === 0 || !URL_CHARACTERS.test(line)) break;
    url += line;
  }
  return url;
}

function isSignInUrl(candidate: string, provider: ProviderKind | undefined): boolean {
  try {
    const url = new URL(candidate);
    // A local callback server is where the browser reports back, not a page to visit.
    if (LOCAL_HOSTS.has(url.hostname)) return false;
    const filter = provider ? SIGN_IN_URL_FILTERS[provider] : undefined;
    return filter ? filter(url) : true;
  } catch {
    return false;
  }
}

export function parseProviderSignInOutput(
  raw: string,
  provider?: ProviderKind,
): ProviderSignInOutput {
  const text = stripTerminalControl(raw);
  const lines = text.split("\n").map((line) => line.trimEnd());
  let url: string | null = null;
  for (let index = 0; index < lines.length && url === null; index += 1) {
    for (const match of (lines[index] ?? "").matchAll(URL_START)) {
      // Sentence punctuation after a link is not part of it.
      const candidate = readWrappedUrl(lines, index, match.index).replace(/[.,;:)\]]+$/, "");
      if (isSignInUrl(candidate, provider)) {
        url = candidate;
        break;
      }
    }
  }
  return { url, asksForCode: CODE_PROMPT.test(text) };
}
