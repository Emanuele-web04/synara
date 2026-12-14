import type { ThreadId, TurnId } from "@synara/contracts";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { Fragment } from "effect/unstable/sql/Statement";

// Capture identities in the rewind transaction before the projections delete
// them. A delta can precede turn.started, so include message-only turns.
// Keep the retained set aligned with retainProjectionTurnsAfterRevert.
export const selectRevertedTurnIds = (
  sql: SqlClient.SqlClient,
  { threadId, turnCount }: { threadId: ThreadId; turnCount: number },
) => sql<{ turnId: TurnId }>`
  SELECT turn_id AS turnId FROM projection_turns
  WHERE thread_id = ${threadId} AND turn_id IS NOT NULL
  UNION
  SELECT turn_id FROM projection_thread_messages
  WHERE thread_id = ${threadId} AND turn_id IS NOT NULL
  EXCEPT
  SELECT turn_id FROM projection_turns
  WHERE thread_id = ${threadId} AND checkpoint_turn_count <= ${turnCount}
`;

// As in the history revision query, +aggregate_kind selects the
// (event_type, stream_id) index instead of walking the whole transcript.
export const selectTurnRemoval = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId | Fragment,
  turnId: TurnId | Fragment,
) => sql`
  SELECT 1 FROM orchestration_events AS event
  WHERE +event.aggregate_kind = 'thread' AND event.stream_id = ${threadId}
    AND event.event_type IN ('thread.reverted', 'thread.conversation-rolled-back')
    AND (event.event_type = 'thread.reverted' OR json_extract(event.payload_json, '$.numTurns') > 0)
    AND EXISTS (
      SELECT 1 FROM json_each(event.payload_json, '$.removedTurnIds') WHERE value = ${turnId}
    )
  LIMIT 1
`;
