import { createHash, timingSafeEqual } from "node:crypto";

export const SSH_TRUSTED_RPC_PATH = "/ssh/v1/rpc";
export const SSH_CAPABILITY_SCHEME = "SynaraSsh";
/** Bridged sessions last an hour; the desktop re-dials before that, reading the capability again. */
export const SSH_TRUSTED_SESSION_SECONDS = 60 * 60;

export function sshCapabilityHeader(capability: string): string {
  return `${SSH_CAPABILITY_SCHEME} ${capability}`;
}

export function readSshCapabilityHeader(value: string | undefined): string | undefined {
  const match = /^SynaraSsh ([A-Za-z0-9_-]{32,128})$/.exec(value ?? "");
  return match?.[1];
}

/** Constant-time comparison; both sides are hashed so their lengths never leak. */
export function sshCapabilityMatches(presented: string | undefined, expected: string): boolean {
  if (!presented || expected.length < 32) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}

/** Names the remote attachment principal without revealing the capability. */
export function sshCapabilityDigest(capability: string): string {
  return createHash("sha256").update(`synara-ssh-capability:${capability}`).digest("hex");
}
