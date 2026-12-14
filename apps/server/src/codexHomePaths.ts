// FILE: codexHomePaths.ts
// Purpose: Pure helpers that mirror how codexAppServerManager.ts decides which
//          CODEX_HOME directory the codex app-server child process runs against.
//          Centralizing this lets consumers outside the manager (the local image
//          allowlist, image-path predictions, etc.) stay in sync with the actual
//          runtime so they don't 404 paths Codex legitimately wrote.
// Layer: Server utility for paths and account-home identity.
// Exports: overlay constants, base/overlay home resolvers, write-home + allowlist helpers.

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

import { codexPathsReferenceSameLocation } from "./codexPathIdentity.ts";
import { expandProviderAccountHomePath } from "./providerAccountHomePath.ts";

export const SYNARA_CODEX_HOME_OVERLAY_DIR = "codex-home-overlay";
export const SYNARA_CODEX_HOME_ACCOUNT_OVERLAYS_DIR = "accounts";
const CODEX_IMPORT_HOME_NAME = "codex-imports";

/** Private native history for external imports and Mate chats lives under this server's state. */
export function resolveCodexImportHome(stateDir: string): string {
  return path.join(stateDir, CODEX_IMPORT_HOME_NAME);
}

/** Each account uses its own config and auth overlay over Synara's import store. */
export function resolveCodexImportOverlayPath(
  importHome: string,
  sourceConfigPath: string,
  authoritativeAuthFilePath: string,
): string {
  const accountKey = createHash("sha256")
    .update(sourceConfigPath)
    .update("\0")
    .update(authoritativeAuthFilePath)
    .digest("hex");
  return path.join(importHome, "overlays", accountKey);
}

/** A nested Synara must never use the parent instance's private Codex history as an account. */
export function withoutInheritedCodexImportHome(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const overlay = env.CODEX_HOME?.trim();
  const sqliteHome = env.CODEX_SQLITE_HOME?.trim();
  if (
    !overlay ||
    !sqliteHome ||
    path.basename(sqliteHome) !== CODEX_IMPORT_HOME_NAME ||
    path.dirname(path.resolve(overlay)) !== path.resolve(sqliteHome, "overlays") ||
    !/^[a-f0-9]{64}$/.test(path.basename(overlay))
  ) {
    return env;
  }
  const { CODEX_HOME: _overlay, CODEX_SQLITE_HOME: _sqliteHome, ...accountEnv } = env;
  return accountEnv;
}

export interface CodexHomePathsInput {
  readonly env?: NodeJS.ProcessEnv;
  readonly homePath?: string;
  readonly shadowHomePath?: string;
  readonly accountId?: string;
  readonly codexImportHome?: string;
}

export function resolveBaseCodexHomePath(
  env: NodeJS.ProcessEnv,
  explicitHomePath?: string,
): string {
  return expandProviderAccountHomePath(
    explicitHomePath?.trim() || env.CODEX_HOME?.trim() || path.join(homedir(), ".codex"),
  );
}

export function resolveSynaraCodexHomeOverlayPath(
  env: NodeJS.ProcessEnv,
  sourceHomePath: string,
  accountSegment?: string,
): string {
  const runtimeHome = env.SYNARA_HOME?.trim();
  const overlayRoot = runtimeHome || path.join(path.dirname(sourceHomePath), ".synara", "runtime");
  const overlayHome = path.join(overlayRoot, SYNARA_CODEX_HOME_OVERLAY_DIR);
  return accountSegment
    ? path.join(overlayHome, SYNARA_CODEX_HOME_ACCOUNT_OVERLAYS_DIR, accountSegment)
    : overlayHome;
}

export function resolveCodexHomeOverlayAccountSegment(
  input: Pick<CodexHomePathsInput, "accountId" | "homePath" | "shadowHomePath">,
): string | undefined {
  const accountId = input.accountId?.trim();
  const shadowHomePath = input.shadowHomePath?.trim();
  if ((!accountId || accountId === "default") && !shadowHomePath) {
    return undefined;
  }

  const label = (accountId || "shadow").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 32) || "codex";
  const digest = createHash("sha256")
    .update(accountId ?? "")
    .update("\0")
    .update(input.homePath ?? "")
    .update("\0")
    .update(shadowHomePath ?? "")
    .digest("hex")
    .slice(0, 12);
  return `${label}-${digest}`;
}

/**
 * Returns the home directory that the codex app-server child process actually
 * writes under. Synara keeps its generated config isolated from the user's
 * source Codex home while linking shared state such as authentication.
 */
export function resolveActiveCodexHomeWritePath(input: CodexHomePathsInput = {}): string {
  const env = input.env ?? process.env;
  const source = resolveBaseCodexHomePath(env, input.homePath);
  const shadow = input.shadowHomePath
    ? resolveBaseCodexHomePath(env, input.shadowHomePath)
    : undefined;
  const accountSegment = resolveCodexHomeOverlayAccountSegment({
    homePath: source,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(shadow ? { shadowHomePath: shadow } : {}),
  });
  const overlay = resolveSynaraCodexHomeOverlayPath(env, source, accountSegment);
  if (input.codexImportHome) {
    const dedicated =
      Boolean(input.homePath?.trim()) &&
      !codexPathsReferenceSameLocation(source, resolveBaseCodexHomePath(env));
    const authHome = shadow ?? (accountSegment && !dedicated ? overlay : source);
    return resolveCodexImportOverlayPath(
      input.codexImportHome,
      path.join(source, "config.toml"),
      path.join(authHome, "auth.json"),
    );
  }
  return path.resolve(source) === path.resolve(overlay) ? source : overlay;
}

/**
 * Returns every Codex home directory we should treat as legitimate when
 * allowlisting locally-generated image files: the source home and the overlay
 * home if they are distinct. Callers pre-`realpath`-resolve these as needed.
 *
 * The overlay candidate remains included so generated images from earlier
 * sessions stay serveable until they are removed.
 */
export function resolveCodexHomeAllowlistCandidates(
  input: CodexHomePathsInput = {},
): readonly string[] {
  const env = input.env ?? process.env;
  const source = resolveBaseCodexHomePath(env, input.homePath);
  const shadow = input.shadowHomePath
    ? resolveBaseCodexHomePath(env, input.shadowHomePath)
    : undefined;
  const accountSegment = resolveCodexHomeOverlayAccountSegment({
    homePath: source,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(shadow ? { shadowHomePath: shadow } : {}),
  });
  const overlay = resolveSynaraCodexHomeOverlayPath(env, source, accountSegment);
  const legacyOverlay = resolveSynaraCodexHomeOverlayPath(env, source);
  const sourceResolved = path.resolve(source);
  const overlayResolved = path.resolve(overlay);
  const candidates = sourceResolved === overlayResolved ? [source] : [source, overlay];
  if (
    path.resolve(legacyOverlay) !== overlayResolved &&
    !candidates.some((candidate) => path.resolve(candidate) === path.resolve(legacyOverlay))
  ) {
    candidates.push(legacyOverlay);
  }
  if (shadow && !candidates.some((candidate) => path.resolve(candidate) === path.resolve(shadow))) {
    candidates.push(shadow);
  }
  if (input.codexImportHome) candidates.push(resolveActiveCodexHomeWritePath(input));
  return candidates;
}
