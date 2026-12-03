import type { ProviderKind, RuntimeMode } from "@synara/contracts";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PROVIDER_RUNTIME_INGESTION_CONSUMER } from "../persistence/Services/ProviderRuntimeEvents.ts";
import { delegatedResultCapacity, renderDelegatedResults } from "./completionContext.ts";

export interface GatewayCompletionRow {
  readonly childThreadId: string;
  readonly creatorThreadId: string;
  readonly initialMessageId: string;
  readonly resultJson: string | null;
  readonly createdAt: string;
}

export interface GatewayCompletionWake {
  readonly operationId: string;
  readonly threadId: string;
  readonly sourceTurnId: string;
  readonly provider: ProviderKind;
  readonly instanceId: string | null;
  readonly runtimeMode: RuntimeMode;
  readonly latestUserMessageAt: string | null;
  readonly childThreadIdsJson: string;
  readonly createdAt: string;
  /** 1 when the creator already holds every result of the wave. */
  readonly allConsumed: number;
  /** The turn that created the wave; waves of one turn resume the creator together. */
  readonly callerTurnId: string | null;
  /** Children of that turn's other armed waves whose initial runs are still unfinished. */
  readonly unfinishedSiblingChildIdsJson: string;
}

/** Durable outbox and provider-send assignments, sharing the command ledger's transaction. */
export const makeCompletionRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const isOutputSettled = (childThreadId: string) =>
    sql<{ count: number }>`
    SELECT count(*) AS count FROM provider_runtime_events
    WHERE thread_id = ${childThreadId} AND sequence > COALESCE((
      SELECT last_acked_sequence FROM provider_runtime_event_consumers
      WHERE consumer_name = ${PROVIDER_RUNTIME_INGESTION_CONSUMER}), 0)
  `.pipe(Effect.map((rows) => rows[0]?.count === 0));
  const hasCompletedRun = (childThreadId: string, turnId: string) =>
    sql<{ count: number }>`
      SELECT count(*) AS count FROM provider_runtime_events AS terminal
      WHERE terminal.thread_id = ${childThreadId} AND terminal.event_type = 'turn.completed'
        AND json_extract(terminal.event_json, '$.payload.state') = 'completed'
        AND (terminal.turn_id = ${turnId} OR (terminal.turn_id IS NULL AND EXISTS (
          SELECT 1 FROM provider_runtime_events AS start
          WHERE start.thread_id = terminal.thread_id AND start.turn_id = ${turnId}
            AND start.event_type = 'turn.started' AND start.sequence < terminal.sequence
            AND NOT EXISTS (SELECT 1 FROM provider_runtime_events AS later
              WHERE later.thread_id = start.thread_id AND later.event_type = 'turn.started'
                AND later.turn_id <> ${turnId} AND later.sequence > start.sequence
                AND later.sequence < terminal.sequence)
        )))
    `.pipe(Effect.map((rows) => (rows[0]?.count ?? 0) > 0));
  const hasGoalHistory = (childThreadId: string, completedAt: string) =>
    sql<{ count: number }>`
    SELECT count(*) AS count FROM orchestration_events
    WHERE stream_id = ${childThreadId} AND event_type = 'thread.meta-updated' AND occurred_at <= ${completedAt}
      AND length(trim(COALESCE(json_extract(payload_json, '$.goal'), ''))) > 0
  `.pipe(Effect.map((rows) => (rows[0]?.count ?? 0) > 0));
  /**
   * The session ending before the initial run's provider turn started, or null. A
   * provider session can close during startup and be recovered for the same request
   * (resumed or started fresh), so an end only counts once nothing restarted the
   * session for this request and it happened at or before `settledBefore`.
   */
  const initialFailure = (childThreadId: string, messageId: string, settledBefore: string) =>
    sql<{ status: string; error: string | null; completedAt: string }>`
    SELECT json_extract(terminal.payload_json, '$.session.status') AS status,
      json_extract(terminal.payload_json, '$.session.lastError') AS error, terminal.occurred_at AS "completedAt"
    FROM orchestration_events AS initial
    JOIN orchestration_events AS terminal ON terminal.stream_id = initial.stream_id
      AND terminal.sequence > initial.sequence AND terminal.event_type = 'thread.session-set'
    WHERE initial.stream_id = ${childThreadId} AND initial.event_type = 'thread.turn-start-requested'
      AND json_extract(initial.payload_json, '$.messageId') = ${messageId}
      AND json_extract(terminal.payload_json, '$.session.status') IN ('error', 'stopped', 'interrupted')
      AND terminal.occurred_at <= ${settledBefore}
      AND NOT EXISTS (SELECT 1 FROM orchestration_events AS later
        WHERE later.stream_id = initial.stream_id AND later.sequence > initial.sequence
          AND later.sequence < terminal.sequence AND later.event_type = 'thread.turn-start-requested')
      AND NOT EXISTS (SELECT 1 FROM orchestration_events AS revived
        WHERE revived.stream_id = initial.stream_id AND revived.sequence > terminal.sequence
          AND revived.event_type = 'thread.session-set'
          AND json_extract(revived.payload_json, '$.session.status') IN ('starting', 'ready', 'running')
          AND NOT EXISTS (SELECT 1 FROM orchestration_events AS next
            WHERE next.stream_id = initial.stream_id AND next.sequence > initial.sequence
              AND next.sequence < revived.sequence AND next.event_type = 'thread.turn-start-requested'))
    ORDER BY terminal.sequence LIMIT 1
  `.pipe(Effect.map((rows) => rows[0] ?? null));
  const pending = () =>
    sql<GatewayCompletionRow>`
    SELECT child_thread_id AS "childThreadId", creator_thread_id AS "creatorThreadId",
      initial_message_id AS "initialMessageId", result_json AS "resultJson", created_at AS "createdAt"
    FROM agent_gateway_completions WHERE delivery_state = 'pending'
    ORDER BY created_at, child_thread_id`.pipe(Effect.map((rows) => rows));
  const saveResult = (childThreadId: string, resultJson: string) =>
    sql`
    UPDATE agent_gateway_completions SET result_json = ${resultJson}
    WHERE child_thread_id = ${childThreadId} AND result_json IS NULL`.pipe(Effect.asVoid);
  const delivered = (childThreadId: string, available: boolean) =>
    sql`
    UPDATE agent_gateway_completions SET delivery_state = ${available ? "delivered" : "unavailable"}
    WHERE child_thread_id = ${childThreadId}`.pipe(Effect.asVoid);

  // Only waves whose initial runs all have durable receipts can resume the creator.
  const pendingWakes = () =>
    sql<GatewayCompletionWake>`
    SELECT op.operation_id AS "operationId", op.caller_thread_id AS "threadId",
      COALESCE(json_extract(op.resume_context_json, '$.sourceTurnId'), op.caller_turn_id) AS "sourceTurnId",
      json_extract(op.resume_context_json, '$.provider') AS provider,
      json_extract(op.resume_context_json, '$.instanceId') AS "instanceId",
      json_extract(op.resume_context_json, '$.runtimeMode') AS "runtimeMode",
      json_extract(op.resume_context_json, '$.latestUserMessageAt') AS "latestUserMessageAt",
      json_group_array(completion.child_thread_id) AS "childThreadIdsJson",
      COALESCE(json_extract(op.resume_context_json, '$.createdAt'),
        MAX(json_extract(completion.result_json, '$.completedAt')), op.updated_at) AS "createdAt",
      MIN(completion.context_consumed) AS "allConsumed",
      op.caller_turn_id AS "callerTurnId",
      (SELECT json_group_array(DISTINCT unfinished.child_thread_id)
        FROM agent_gateway_operations AS sibling
        JOIN json_each(sibling.plan_json) AS sibling_entry
        JOIN agent_gateway_completions AS unfinished
          ON unfinished.child_thread_id = json_extract(sibling_entry.value, '$.ids.threadId')
        WHERE sibling.caller_thread_id = op.caller_thread_id
          AND sibling.caller_turn_id IS op.caller_turn_id
          AND sibling.operation_id <> op.operation_id
          AND sibling.status = 'completed' AND sibling.resume_context_json IS NOT NULL
          AND (unfinished.delivery_state = 'pending' OR unfinished.result_json IS NULL)
      ) AS "unfinishedSiblingChildIdsJson"
    FROM agent_gateway_operations AS op
    JOIN json_each(op.plan_json) AS entry
    JOIN agent_gateway_completions AS completion
      ON completion.child_thread_id = json_extract(entry.value, '$.ids.threadId')
    WHERE op.status = 'completed' AND op.resume_context_json IS NOT NULL
      AND completion.delivery_state <> 'pending' AND completion.result_json IS NOT NULL
    GROUP BY op.operation_id
    HAVING COUNT(*) = op.requested_count
    ORDER BY op.created_at, op.operation_id
  `.pipe(Effect.map((rows) => rows));
  const finishWake = (operationId: string) =>
    sql`UPDATE agent_gateway_operations SET resume_context_json = NULL
      WHERE operation_id = ${operationId}`.pipe(Effect.asVoid);

  // The creator took a newer turn while the wave ran. Freeze the turn the wake now
  // follows, and its timestamp, so a replay dispatches the identical command.
  const repinWake = (
    operationId: string,
    pin: {
      readonly sourceTurnId: string;
      readonly latestUserMessageAt: string | null;
      readonly createdAt: string;
    },
  ) =>
    sql`UPDATE agent_gateway_operations
      SET resume_context_json = json_set(resume_context_json,
        '$.sourceTurnId', ${pin.sourceTurnId},
        '$.latestUserMessageAt', ${pin.latestUserMessageAt},
        '$.createdAt', ${pin.createdAt})
      WHERE operation_id = ${operationId} AND resume_context_json IS NOT NULL`.pipe(Effect.asVoid);

  // A creator that read a child's terminal result itself already holds it: delivering it
  // again as context, or resuming for it, would repeat the same work. A thread read counts
  // only once the result is stored, so reading a child that is still running changes nothing.
  const markReadByCreator = (
    creatorThreadId: string,
    childThreadIds: ReadonlyArray<string>,
    requireStoredResult: boolean,
  ) =>
    sql`UPDATE agent_gateway_completions SET context_consumed = 1
      WHERE creator_thread_id = ${creatorThreadId}
        AND context_consumed = 0 AND context_event_sequence IS NULL
        AND child_thread_id IN (SELECT value FROM json_each(${JSON.stringify(childThreadIds)}))
        AND (${requireStoredResult ? 1 : 0} = 0 OR result_json IS NOT NULL)`.pipe(Effect.asVoid);

  const claimContext = (creatorThreadId: string, eventSequence: number, maxChars: number) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const rows = yield* sql<GatewayCompletionRow>`
        SELECT child_thread_id AS "childThreadId", creator_thread_id AS "creatorThreadId",
          initial_message_id AS "initialMessageId", result_json AS "resultJson", created_at AS "createdAt"
        FROM agent_gateway_completions
        WHERE creator_thread_id = ${creatorThreadId} AND result_json IS NOT NULL
          AND (delivery_state = 'delivered' OR (delivery_state = 'pending' AND EXISTS (
            SELECT 1 FROM projection_thread_activities AS activity
            WHERE activity.activity_id = 'gateway-completion:' || child_thread_id
              AND activity.thread_id = ${creatorThreadId} AND activity.kind = 'synara.task.completed'
          )))
          AND context_consumed = 0
          AND (context_event_sequence = ${eventSequence} OR (context_event_sequence IS NULL
            AND NOT EXISTS (SELECT 1 FROM agent_gateway_completions AS assigned
              WHERE assigned.context_event_sequence = ${eventSequence})))
        ORDER BY created_at, child_thread_id`;
        // Results beyond one send's capacity wait for the next one.
        const taken = rows.slice(0, delegatedResultCapacity(maxChars));
        const blocks = renderDelegatedResults(
          taken.map((row) => row.resultJson ?? ""),
          maxChars,
        );
        let text = "";
        for (const [index, row] of taken.entries()) {
          const block = blocks[index]!;
          if (text.length + block.length > maxChars) break;
          yield* sql`UPDATE agent_gateway_completions SET context_event_sequence = ${eventSequence}
          WHERE child_thread_id = ${row.childThreadId}`;
          text += block;
        }
        return text;
      }),
    );

  // Settle consumption and the existing provider-command receipt atomically.
  // Rejection releases the results; safe retries retain the exact assignment.
  // Uncertain sends remain held behind the existing reconciliation gate.
  const settleContext = <E, R>(
    eventSequence: number,
    accepted: boolean,
    settle: Effect.Effect<boolean, E, R>,
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const completed = yield* settle;
        if (completed) {
          yield* sql`UPDATE agent_gateway_completions
          SET context_consumed = ${accepted ? 1 : 0},
              context_event_sequence = ${accepted ? eventSequence : null}
          WHERE context_event_sequence = ${eventSequence}`;
        }
        return completed;
      }),
    );
  return {
    hasCompletedRun,
    isOutputSettled,
    initialFailure,
    hasGoalHistory,
    pending,
    saveResult,
    delivered,
    pendingWakes,
    finishWake,
    repinWake,
    markReadByCreator,
    claimContext,
    settleContext,
  };
});

export type CompletionRepository = Effect.Success<typeof makeCompletionRepository>;
