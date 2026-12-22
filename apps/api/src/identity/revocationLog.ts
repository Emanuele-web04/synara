import type { RevocationKind } from "@synara/contracts";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema";
import { revocationEvents } from "../db/schema";

type RevocationWriter = Pick<NodePgDatabase<typeof schema>, "insert">;
type RevocationEventInput = { hostId: string; kind: RevocationKind; subject?: string };

/** Retention does not run here: callers hold row and advisory locks, and a backlog sweep would serialize unrelated host mutations. */
export async function writeRevocationEvents(
  writer: RevocationWriter,
  values: readonly RevocationEventInput[],
): Promise<void> {
  if (values.length > 0) {
    await writer.insert(revocationEvents).values(
      values.map((event) => ({
        hostId: event.hostId,
        kind: event.kind,
        subject: event.subject ?? null,
      })),
    );
  }
}
