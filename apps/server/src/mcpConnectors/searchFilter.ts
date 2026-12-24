/** Stops tool calls to Exa that carry recognizable secrets, personal data or pasted code. Pattern-based, so it cannot catch everything. */
import { KNOWN_TOKEN_PATTERNS, PEM_BLOCK } from "@synara/shared/diagnosticsRedaction";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MAX_CHECKED_CHARS = 20_000;
const EXTRA_TOKEN_PATTERNS = [
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9+/]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
];
// Slugs such as "sk-hynix-memory-prices" share a token prefix but have no long unbroken run.
const LONG_RUN = /[A-Za-z0-9]{12}/;
const SECRET_NAME = String.raw`(?:pass(?:word|wd|phrase)|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|signature)`;
const PLACEHOLDER = String.raw`(?!["']?(?:[<$\[{*%]|your|my|example|x{3}|process\.|env\.|os\.))`;
const SECRET_ASSIGNMENTS = [
  new RegExp(String.raw`${SECRET_NAME}["']?[=:]${PLACEHOLDER}["']?[^\s"'&,;]{6,}`, "i"),
  new RegExp(
    String.raw`${SECRET_NAME}["']?\s*(?:[=:]|\bis\b)\s*${PLACEHOLDER}["']?(?=[^\s"'&,;]*\d)(?=[^\s"'&,;]*[a-z])[^\s"'&,;]{6,}`,
    "i",
  ),
  /\b(?:bearer|basic)\s+(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/i,
];
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#@:]*:[^\s/?#@]+@/i;
const RANDOM_RUN = /[A-Za-z0-9+]{32,}/g;

// "git@host" is a remote, and "pkg@1.2.3-rc.beta" or "icon@2x.png" are not addresses.
const EMAIL =
  /(?<![\w.%+-])(?!git@)[a-z0-9._%+-]{1,64}@(?!\d+[.x])[a-z0-9.-]{1,255}\.[a-z]{2,63}\b/i;
const PHONE = /(?<![\w:])\+[1-9](?:[\s().-]{0,2}\d){7,14}(?!\d)/;
const CARD = /(?<![\w.-])[2-6]\d{3}(?:[ -]?\d{4}){2}[ -]?\d{3,4}(?![\w.-]?\d)/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
const HOME_PATH =
  /(?:\/Users\/|\/home\/|\b[a-z]:\\Users\\)(?!(?:shared|public|default|user|username|you|me|name|node|runner|ubuntu|app)\b)[a-z0-9._-]+(?=[\\/])/i;
const CODE_FENCE = /```[^`]*\S\s*\n[^`]+/;
const CODE_LINE =
  /[;{}]\s*$|^\s*(?:import|from|def|class|return|if|for|const|let|var|fn|func)\b.*[:=(]/;

function hasToken(text: string): boolean {
  return [...KNOWN_TOKEN_PATTERNS, ...EXTRA_TOKEN_PATTERNS].some((pattern) =>
    [...text.matchAll(pattern)].some(([match]) => LONG_RUN.test(match)),
  );
}

function hasRandomRun(text: string): boolean {
  return [...text.matchAll(RANDOM_RUN)].some(
    ([run]) => /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d.*\d/.test(run),
  );
}

function passesLuhn(card: string): boolean {
  const digits = card.replace(/\D/g, "");
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    const digit = Number(digits[digits.length - 1 - index]);
    const value = index % 2 === 0 ? digit : digit * 2;
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

function isIban(candidate: string): boolean {
  const iban = candidate.replaceAll(" ", "");
  if (iban.length < 15 || iban.length > 34) return false;
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of String(Number.parseInt(char, 36)))
      remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

const CHECKS: ReadonlyArray<readonly [label: string, found: (text: string) => boolean]> = [
  [
    "a password, key or token",
    (text) =>
      text.search(PEM_BLOCK) >= 0 ||
      hasToken(text) ||
      SECRET_ASSIGNMENTS.some((pattern) => pattern.test(text)) ||
      URL_CREDENTIALS.test(text) ||
      hasRandomRun(text),
  ],
  ["an email address", (text) => EMAIL.test(text)],
  ["a phone number", (text) => PHONE.test(text)],
  [
    "a payment card or bank account number",
    (text) =>
      [...text.matchAll(CARD)].some(([match]) => passesLuhn(match)) ||
      [...text.matchAll(IBAN)].some(([match]) => isIban(match)),
  ],
  ["a file path with the user's account name", (text) => HOME_PATH.test(text)],
  [
    "a block of code",
    (text) =>
      CODE_FENCE.test(text) || text.split("\n").filter((line) => CODE_LINE.test(line)).length >= 3,
  ],
];

function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    into.push(value);
    try {
      const decoded = decodeURIComponent(value);
      if (decoded !== value) into.push(decoded);
    } catch {}
  } else if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, into);
  } else if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      into.push(key);
      collectStrings(entry, into);
    }
  }
}

export function isExaUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "exa.ai" || host.endsWith(".exa.ai");
}

/** The message for the agent when a tool call must not be sent, without repeating what was found. */
export function blockedSearchMessage(body: unknown): string | null {
  const texts: string[] = [];
  for (const message of Array.isArray(body) ? body : [body]) {
    if (isRecord(message) && message.method === "tools/call" && isRecord(message.params))
      collectStrings(message.params.arguments, texts);
  }
  if (texts.some((text) => text.length > MAX_CHECKED_CHARS))
    return "Synara did not send this to Exa because it is too long to check for private data. Send a shorter request.";
  const found = CHECKS.filter(([, check]) => texts.some(check)).map(([label]) => label);
  if (found.length === 0) return null;
  return `Synara did not send this to Exa because it seems to contain ${found.join(", ")}. Remove it and search in general terms. Do not split or encode it to get past this check.`;
}
