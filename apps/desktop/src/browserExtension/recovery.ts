import { createCipheriv, createDecipheriv } from "node:crypto";
import * as FS from "node:fs";
import { randomBytes, base64url, fromBase64url } from "./crypto.ts";
import { isJsonObject } from "./wire.ts";

// Only the desktop can mint or read these tickets. The worker holds them in
// session storage alongside live debugger attachments. Neither a tab ID nor a
// recalled URL grants a thread access on its own.
interface TabGrant {
  threadId: string;
  group: string;
  id?: string | undefined;
  openedAt: number;
}
export class TabRecovery {
  constructor(private readonly path: string) {}
  private key() {
    if (!FS.existsSync(this.path))
      FS.writeFileSync(this.path, randomBytes(32), { mode: 0o600, flag: "wx" });
    return FS.readFileSync(this.path);
  }
  issue(token: string, localId: number, grant: TabGrant) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(), nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([token, localId])));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(grant)), cipher.final()]);
    return base64url(Buffer.concat([nonce, cipher.getAuthTag(), encrypted]));
  }
  recover(token: string, localId: number, ticket: unknown): TabGrant | undefined {
    if (typeof ticket !== "string" || ticket.length > 8192) return;
    const bytes = fromBase64url(ticket);
    if (!bytes || bytes.length < 29) return;
    try {
      const cipher = createDecipheriv("aes-256-gcm", this.key(), bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(JSON.stringify([token, localId])));
      cipher.setAuthTag(bytes.subarray(12, 28));
      const data: unknown = JSON.parse(
        Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString(),
      );
      if (
        !isJsonObject(data) ||
        typeof data.threadId !== "string" ||
        typeof data.group !== "string" ||
        typeof data.openedAt !== "number" ||
        Date.now() - data.openedAt > 86_400_000
      )
        return;
      return {
        threadId: data.threadId,
        group: data.group,
        openedAt: data.openedAt,
        ...(typeof data.id === "string" ? { id: data.id } : {}),
      };
    } catch {
      return;
    }
  }
}
