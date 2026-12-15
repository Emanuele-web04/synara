import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const MACHINE_ID_SALT = "synara-machine-id-v1:";
const READ_TIMEOUT_MS = 3_000;

export function hashMachineId(raw: string): string | undefined {
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  return createHash("sha256")
    .update(MACHINE_ID_SALT + normalized)
    .digest("hex")
    .slice(0, 32);
}

export function parseIoregPlatformUuid(output: string): string | undefined {
  return /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/u.exec(output)?.[1];
}

export function parseWindowsMachineGuid(output: string): string | undefined {
  return /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/u.exec(output)?.[1];
}

function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: READ_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function readRawMachineId(): Promise<string | undefined> {
  switch (process.platform) {
    case "darwin":
      return parseIoregPlatformUuid(
        await run("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]),
      );
    case "linux":
      for (const path of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        const value = (await readFile(path, "utf8").catch(() => "")).trim();
        if (value) return value;
      }
      return undefined;
    case "win32":
      return parseWindowsMachineGuid(
        await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]),
      );
    default:
      return undefined;
  }
}

export async function readMachineId(): Promise<string | undefined> {
  try {
    const raw = await readRawMachineId();
    return raw ? hashMachineId(raw) : undefined;
  } catch {
    return undefined;
  }
}
