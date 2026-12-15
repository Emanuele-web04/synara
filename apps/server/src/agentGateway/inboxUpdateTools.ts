// FILE: inboxUpdateTools.ts
// Purpose: The `synara_inbox_update` gateway tool: the one format an agent uses to tell the user
//          something in the Inbox. It validates the update (its blocks as `synara_show_visual`
//          does) and records it as an `inbox.update` activity on the agent's running turn; the
//          Inbox feed draws the thread's latest one as its card.
// Layer: Agent Gateway tool (provider-neutral; every provider with the thread-scoped gateway)
// Exports: makeAgentGatewayInboxUpdateTools, INBOX_UPDATES_PER_TURN_LIMIT

import {
  INBOX_UPDATE_MAX_ACTIONS,
  INBOX_UPDATE_MAX_ATTACHMENTS,
  INBOX_UPDATE_MAX_BLOCKS,
  INBOX_UPDATE_MAX_BYTES,
  INBOX_UPDATE_TOOL_NAME,
  INLINE_VISUAL_BLOCK_TYPES,
  InboxUpdate,
} from "@synara/contracts";
import { Effect, Schema } from "effect";

import { stableGatewayDigest } from "./creationUtils.ts";
import { readSpecBlocks } from "./inlineVisualTools.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import { ToolInputError, errorText } from "./toolInput.ts";
import type { ToolEntry } from "./toolRuntime.ts";

/** A later update replaces the earlier one in the Inbox; past this a turn is looping. */
export const INBOX_UPDATES_PER_TURN_LIMIT = 3;
const TRACKED_TURNS_MAX = 512;

const DESCRIPTION = [
  "Post an update to the user's Inbox: the card they see there instead of your transcript. Call it once when you finish work they should look at (kind review), need them to choose (decision), cannot go on without them (blocked), or have something they should know (fyi). Never for progress. A later call replaces the earlier card.",
  'title: the outcome or the question in a few plain words, no filler ("PR #42 is green and ready for review", "Which pricing page should we ship?").',
  "summary: one to three short Markdown sentences with the facts that matter; link PRs, docs and files.",
  `blocks: up to ${INBOX_UPDATE_MAX_BLOCKS} components drawn in the card, the same as synara_show_visual (${INLINE_VISUAL_BLOCK_TYPES.join(", ")}). Use them when they read faster than prose: stats for headline numbers, compare for options, a checklist for what you did, a table for results.`,
  `attachments: up to ${INBOX_UPDATE_MAX_ATTACHMENTS} absolute paths of images, videos or files you made or used (screenshots, recordings, reports), or https URLs. Images and videos show inline; files open from the card. Give each a short label and, when it helps, a caption.`,
  `actions: up to ${INBOX_UPDATE_MAX_ACTIONS} one-click replies, best first, each a label and the exact message the user would type ("Ship it", "Use option B"). Mark the recommended one primary. Give actions for every decision.`,
  "Never include secrets. Keep the update short: the user decides from the card alone.",
].join(" ");

export interface AppendInboxUpdateActivityInput {
  readonly threadId: string;
  readonly turnId: string;
  /** Stable for identical content in the same turn, so a retried call is the same command. */
  readonly digest: string;
  readonly update: InboxUpdate;
}

export interface InboxUpdateToolsInput {
  /** Records the update on the caller's thread; an identical retry succeeds. */
  readonly appendUpdateActivity: (
    input: AppendInboxUpdateActivityInput,
  ) => Effect.Effect<void, unknown>;
}

const decodeUpdate = Schema.decodeUnknownSync(InboxUpdate);

function readInboxUpdate(args: Record<string, unknown>): InboxUpdate {
  const { blocks, ...rest } = args;
  let update: InboxUpdate;
  try {
    update = decodeUpdate(rest);
  } catch (error) {
    throw new ToolInputError(`Invalid update: ${errorText(error)}`);
  }
  const withBlocks = blocks === undefined ? update : { ...update, blocks: readSpecBlocks(blocks) };
  if (withBlocks.blocks !== undefined && withBlocks.blocks.length > INBOX_UPDATE_MAX_BLOCKS) {
    throw new ToolInputError(`An update holds at most ${INBOX_UPDATE_MAX_BLOCKS} blocks.`);
  }
  if ((withBlocks.actions?.filter((action) => action.primary).length ?? 0) > 1) {
    throw new ToolInputError("Mark at most one action primary.");
  }
  const bytes = Buffer.byteLength(JSON.stringify(withBlocks), "utf8");
  if (bytes > INBOX_UPDATE_MAX_BYTES) {
    throw new ToolInputError(
      `The update is ${bytes} bytes; keep it under ${INBOX_UPDATE_MAX_BYTES / 1024} KiB.`,
    );
  }
  return withBlocks;
}

export function makeAgentGatewayInboxUpdateTools(
  input: InboxUpdateToolsInput,
): ReadonlyArray<ToolEntry> {
  // Updates posted per running turn, in memory only: a guard against a looping agent.
  const updatesByTurn = new Map<string, Set<string>>();
  const turnUpdates = (key: string) => {
    let updates = updatesByTurn.get(key);
    if (updates === undefined) {
      while (updatesByTurn.size >= TRACKED_TURNS_MAX) {
        updatesByTurn.delete(updatesByTurn.keys().next().value!);
      }
      updates = new Set();
      updatesByTurn.set(key, updates);
    }
    return updates;
  };

  const postUpdate: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: INBOX_UPDATE_TOOL_NAME,
      description: DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 120 },
          kind: { type: "string", enum: ["decision", "review", "blocked", "fyi"] },
          summary: { type: "string", minLength: 1, maxLength: 2000 },
          blocks: {
            type: "array",
            minItems: 1,
            maxItems: INBOX_UPDATE_MAX_BLOCKS,
            items: {
              type: "object",
              properties: { type: { type: "string", enum: [...INLINE_VISUAL_BLOCK_TYPES] } },
              required: ["type"],
            },
          },
          attachments: {
            type: "array",
            minItems: 1,
            maxItems: INBOX_UPDATE_MAX_ATTACHMENTS,
            items: {
              type: "object",
              properties: {
                source: { type: "string", minLength: 1, maxLength: 2048 },
                label: { type: "string", minLength: 1, maxLength: 120 },
                caption: { type: "string", minLength: 1, maxLength: 300 },
              },
              required: ["source"],
              additionalProperties: false,
            },
          },
          actions: {
            type: "array",
            minItems: 1,
            maxItems: INBOX_UPDATE_MAX_ACTIONS,
            items: {
              type: "object",
              properties: {
                label: { type: "string", minLength: 1, maxLength: 40 },
                message: { type: "string", minLength: 1, maxLength: 2000 },
                primary: { type: "boolean" },
              },
              required: ["label", "message"],
              additionalProperties: false,
            },
          },
        },
        required: ["title", "kind"],
        additionalProperties: false,
      },
      annotations: {
        title: "Post an Inbox update",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const update = yield* Effect.try({
          try: () => readInboxUpdate(args),
          catch: (cause) => cause,
        });
        const turnId = context.callerTurnId;
        if (turnId === null) {
          return yield* Effect.fail(
            new ToolInputError("Inbox updates can only be posted during an active turn."),
          );
        }
        const digest = stableGatewayDigest({
          kind: "inbox-update",
          threadId: context.callerThreadId,
          turnId,
          update,
        });
        const turnKey = `${context.callerThreadId}\u0000${turnId}`;
        const posted = turnUpdates(turnKey);
        if (!posted.has(digest) && posted.size >= INBOX_UPDATES_PER_TURN_LIMIT) {
          return yield* Effect.fail(
            new ToolInputError(
              `This turn already posted ${INBOX_UPDATES_PER_TURN_LIMIT} updates. Post one final update instead.`,
            ),
          );
        }
        // Stop may have ended the turn while the update was checked.
        yield* context.assertCallerTurnActive();
        yield* input
          .appendUpdateActivity({ threadId: context.callerThreadId, turnId, digest, update })
          .pipe(
            Effect.mapError(
              (cause) => new ToolInputError(`The update could not be posted: ${errorText(cause)}`),
            ),
          );
        posted.add(digest);
        return mcpToolResultJson({
          posted: true,
          title: update.title,
          message:
            "The update is the user's Inbox card for this thread. Keep your reply brief; do not repeat the update.",
        });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  return [postUpdate];
}
