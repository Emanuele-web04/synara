import type { ProviderKind } from "@synara/contracts";

export interface ProviderSignInOutput {
  readonly url: string | null;
  readonly asksForCode: boolean;
}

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

// agy's sign-in lands on its callback page (code to paste) or its loopback server; no other agy output is a page worth opening.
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

const SIGN_IN_URL_FILTERS: Partial<Record<ProviderKind, (url: URL) => boolean>> = {
  antigravity: isAgySignInUrl,
};

function readAgyCode(pasted: string): string | null {
  let url: URL;
  try {
    url = new URL(pasted);
  } catch {
    return /\s/.test(pasted) ? null : pasted;
  }
  return `${url.origin}${url.pathname}` === AGY_CALLBACK && url.searchParams.get("code")
    ? pasted
    : null;
}

const CODE_READERS: Partial<Record<ProviderKind, (pasted: string) => string | null>> = {
  antigravity: readAgyCode,
};

/** Control characters would act as keystrokes in the login's terminal. */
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

/** CLIs that lay out their own output break long links at terminal width, so link-only following lines belong to the link. */
function readWrappedUrl(lines: readonly string[], lineIndex: number, start: number): string {
  let url = (lines[lineIndex] ?? "").slice(start).split(/\s/)[0] ?? "";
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
      const candidate = readWrappedUrl(lines, index, match.index).replace(/[.,;:)\]]+$/, "");
      if (isSignInUrl(candidate, provider)) {
        url = candidate;
        break;
      }
    }
  }
  return { url, asksForCode: CODE_PROMPT.test(text) };
}
