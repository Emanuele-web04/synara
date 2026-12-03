// FILE: sshHostRecords.ts
// Purpose: The desktop's own record of each SSH host it manages. SSH hosts have no account row
//          (ADR 0017), so this file per host is their identity on this desktop: alias and
//          route, the host's environment id, label, and whether to reconnect on startup.
//          Records are scoped to the signed-in account so another account never sees them.
// Layer: Desktop-managed SSH hosts (controller side)
// Exports: SshHostRecord, sshHostId, isSshHostId, listSshHostRecords, readSshHostRecord,
//          writeSshHostRecord, mutateSshHostRecord, sshHostAsAccountHost

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { AccountHost } from "@synara/contracts";
import { Schema } from "effect";

import { withCredentialFileLock } from "../accountCredentialLock";
import type { RemoteAccountBinding } from "../persistence/Services/RemoteHostTrust";
import { forgetSshRoute, sshRouteFile, SshRoute, writeSshRecordFile } from "./sshTransport";

const Binding = Schema.Struct({
  controllerEnvironmentId: Schema.String,
  accountAuthority: Schema.String,
  userId: Schema.String,
  organizationId: Schema.String,
});

export const SshHostRecord = Schema.Struct({
  ...SshRoute.fields,
  platform: Schema.optionalKey(Schema.Literals(["darwin", "linux"])),
  environmentId: Schema.String.check(Schema.isMinLength(1)),
  label: Schema.String.check(Schema.isMinLength(1)),
  desired: Schema.Boolean,
  addedAt: Schema.String,
  binding: Binding,
});
export type SshHostRecord = typeof SshHostRecord.Type;

const SSH_HOST_ID_PREFIX = "ssh:";

/** Host ids for SSH hosts never collide with account host ids (UUIDs). */
export function sshHostId(environmentId: string): string {
  return `${SSH_HOST_ID_PREFIX}${environmentId}`;
}

export function isSshHostId(hostId: string): boolean {
  return hostId.startsWith(SSH_HOST_ID_PREFIX);
}

export function sameBinding(left: RemoteAccountBinding, right: RemoteAccountBinding): boolean {
  return (
    left.controllerEnvironmentId === right.controllerEnvironmentId &&
    left.accountAuthority === right.accountAuthority &&
    left.userId === right.userId &&
    left.organizationId === right.organizationId
  );
}

const decode = Schema.decodeUnknownOption(SshHostRecord);

async function readRecordFile(file: string): Promise<SshHostRecord | undefined> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const record = decode(JSON.parse(text));
    return record._tag === "Some" ? record.value : undefined;
  } catch {
    return undefined;
  }
}

/** Records written by earlier builds (no environment or binding) are ignored, not migrated. */
export async function listSshHostRecords(
  baseDir: string,
  binding: RemoteAccountBinding,
): Promise<readonly SshHostRecord[]> {
  const directory = dirname(sshRouteFile(baseDir, binding, "probe"));
  const names = await readdir(directory).catch(() => [] as string[]);
  const records = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map((name) => readRecordFile(join(directory, name))),
  );
  return records
    .filter((record): record is SshHostRecord => record !== undefined)
    .filter((record) => sameBinding(record.binding, binding))
    .toSorted((left, right) => left.addedAt.localeCompare(right.addedAt));
}

export async function readSshHostRecord(
  baseDir: string,
  binding: RemoteAccountBinding,
  environmentId: string,
): Promise<SshHostRecord | undefined> {
  const record = await readRecordFile(sshRouteFile(baseDir, binding, environmentId));
  return record && sameBinding(record.binding, binding) && record.environmentId === environmentId
    ? record
    : undefined;
}

export function writeSshHostRecord(baseDir: string, record: SshHostRecord): Promise<void> {
  return writeSshRecordFile(
    sshRouteFile(baseDir, record.binding, record.environmentId),
    Schema.encodeSync(SshHostRecord)(record),
  );
}

/** Merge against the latest record under the same lock used by setup, disconnect and forget. */
export function mutateSshHostRecord(
  baseDir: string,
  binding: RemoteAccountBinding,
  environmentId: string,
  change: (current: SshHostRecord | undefined) => SshHostRecord | undefined,
): Promise<SshHostRecord | undefined> {
  const file = sshRouteFile(baseDir, binding, environmentId);
  return withCredentialFileLock(file, async () => {
    const current = await readSshHostRecord(baseDir, binding, environmentId);
    const next = change(current);
    if (next !== current) {
      if (next) await writeSshHostRecord(baseDir, next);
      else await forgetSshRoute(file);
    }
    return current;
  });
}

/**
 * SSH hosts appear in the same host list as account hosts so the existing connection,
 * workspace and settings code works unchanged. They are always the signed-in user's own,
 * linked (trusted through SSH) and never shared with the workspace.
 */
export function sshHostAsAccountHost(record: SshHostRecord): AccountHost {
  return {
    id: sshHostId(record.environmentId),
    environmentId: record.environmentId as AccountHost["environmentId"],
    name: record.label,
    platform: record.platform ?? "linux",
    kind: "ssh-managed",
    endpoints: [],
    appVersion: record.version,
    ownerUserId: record.binding.userId,
    discoverable: false,
    linked: true,
    keyGeneration: 0,
    mine: true,
    createdAt: record.addedAt,
    lastSeenAt: record.addedAt,
  };
}
