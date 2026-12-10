// FILE: mateTools.ts
// Purpose: SynMate's gateway tools for mate chats: the roster, delegation to another mate, delegation
//          status, mate proposals and suggestions, and adding a folder as a Synara project.
//          Advertised only to mate chats; every handler re-checks the caller.
// Layer: Agent gateway tools
// See: docs/plans/mates.md

import {
  MATE_BRIEF_MAX_LENGTH,
  MATE_NAME_MAX_LENGTH,
  MATE_ROLE_MAX_LENGTH,
  MateDraft,
  ProjectId,
  ThreadId,
  type Mate,
} from "@synara/contracts";
import { Effect, Schema } from "effect";

import { describeMateScope } from "../mates/matePrompts.ts";
import type {
  MateCaller,
  MateDelegationOutcome,
  MateServiceShape,
} from "../mates/Services/MateService.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import { ToolInputError, errorText, readStringArg } from "./toolInput.ts";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  WRITE_TOOL_ANNOTATIONS,
  type ToolContext,
  type ToolEntry,
} from "./toolRuntime.ts";

const decodeDraft = Schema.decodeUnknownEffect(MateDraft);

const rosterEntry = (mate: Mate, self: Mate) => ({
  mateId: mate.id,
  name: mate.name,
  kind: mate.kind,
  role: mate.role,
  scope: describeMateScope(mate.scope, []),
  status: mate.status,
  autonomy: mate.autonomy,
  you: mate.id === self.id,
});

/** The `paths` argument: repository paths as strings, blanks dropped. */
const readPathsArg = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 16)
    : [];

/** What the model tells the user next, by how the hand-off went out. */
const delegationNote = (delegation: MateDelegationOutcome): string => {
  if (delegation.state === "awaiting-start") {
    return "This mate asks before starting: the user sees Start / Not now. Tell the user it waits for their Start.";
  }
  if (delegation.startedIn) {
    return `Started its task in ${delegation.startedIn.projectName}. The result comes back as a Mates report; tell the user in one line who is on it.`;
  }
  if (delegation.sentToChat === "no-repository") {
    return "It has no repository in its scope, so the brief went to its chat. The result comes back as a Mates report; tell the user in one line who is on it.";
  }
  return "Sent. The result comes back as a Mates report; tell the user in one line who is on it.";
};

export function makeMateTools(dependencies: {
  readonly mates: MateServiceShape;
}): ReadonlyArray<ToolEntry> {
  const { mates } = dependencies;

  const resolveCaller = (context: Pick<ToolContext, "callerThreadId" | "callerTurnId">) =>
    mates.resolveCaller({
      threadId: ThreadId.makeUnsafe(context.callerThreadId),
      turnId: context.callerTurnId,
    });

  /** A mate chat locked by the Alto gate hears why, with the code a client can match. */
  const requireCaller = (context: ToolContext) =>
    resolveCaller(context).pipe(
      Effect.mapError((error) =>
        error.code === "subscription-required"
          ? new ToolInputError(`SUBSCRIPTION_REQUIRED: ${error.message}`)
          : error,
      ),
      Effect.flatMap((caller) =>
        caller
          ? Effect.succeed(caller)
          : Effect.fail(new ToolInputError("Only mate chats can use this tool.")),
      ),
    );

  const advertisedTo = (context: Omit<ToolContext, "jsonRpcRequestId">) =>
    resolveCaller(context).pipe(
      Effect.map((caller) => caller !== null),
      Effect.orElseSucceed(() => false),
    );

  const run = (
    context: ToolContext,
    body: (caller: MateCaller) => Effect.Effect<unknown, unknown>,
  ) =>
    requireCaller(context).pipe(
      Effect.flatMap(body),
      Effect.map((value) => mcpToolResultJson(value)),
      Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error)))),
    );

  const list: ToolEntry = {
    requiredCapability: "thread:read",
    advertisedTo,
    definition: {
      name: "synara_mates_list",
      description:
        "List your mates: id, name, role, scope, status (idle/working/waiting/paused) and whether new work starts on its own. Use a mateId with synara_mate_delegate.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "List mates", ...READ_ONLY_TOOL_ANNOTATIONS },
    },
    handler: (_args, context) =>
      run(context, (caller) =>
        mates.roster().pipe(
          Effect.map((roster) => ({
            mates: roster.map((mate) => rosterEntry(mate, caller.mate)),
          })),
        ),
      ),
  };

  const delegate: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_delegate",
      description:
        "Hand work to another mate. By default (mode \"do\") Synara starts that mate's task at once in its repository, with your brief plus the user's original request; pass projectId when the mate works in several repositories. Mode \"ask\" sends the brief to its chat instead: for questions, or work that needs its judgement before any task. A mate without a repository, or one that asks before starting, always gets the chat. Without mateId, pass projectId (and paths) and Synara picks the mate that owns that work. Synara reports the result back to you as a 'Mates report' message: do not poll. Reuse the same requestId when retrying. At most 4 per turn; chains stop at 3 mates and never return to a mate already in the chain.",
      inputSchema: {
        type: "object",
        properties: {
          mateId: {
            type: "string",
            description: "Target mate id from synara_mates_list; leave out to route by projectId.",
          },
          brief: {
            type: "string",
            maxLength: MATE_BRIEF_MAX_LENGTH,
            description: "What to do and when it is done, in plain words.",
          },
          requestId: {
            type: "string",
            description: "Your idempotency key for this hand-off (for example a short slug).",
          },
          mode: {
            type: "string",
            enum: ["do", "ask"],
            description: 'Default "do": start its task now. "ask": message its chat first.',
          },
          projectId: {
            type: "string",
            description: "The project the work runs in; it must be in the mate's scope.",
          },
          baseRef: {
            type: "string",
            description: "The branch its task starts from, to build on an earlier task's work.",
          },
          paths: {
            type: "array",
            items: { type: "string" },
            maxItems: 16,
            description:
              "Repository paths the work touches; only used to pick the mate without mateId.",
          },
        },
        required: ["brief", "requestId"],
        additionalProperties: false,
      },
      annotations: { title: "Delegate to a mate", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          yield* context.assertCallerTurnActive();
          const mateId = readStringArg(args, "mateId")?.trim() || null;
          const brief = readStringArg(args, "brief", { required: true })!;
          const requestId = readStringArg(args, "requestId", { required: true })!;
          const mode = readStringArg(args, "mode");
          const projectId = readStringArg(args, "projectId")?.trim();
          const baseRef = readStringArg(args, "baseRef")?.trim();
          const paths = readPathsArg(args.paths);
          if (!brief.trim()) return yield* Effect.fail(new ToolInputError("The brief is empty."));
          if (mode !== undefined && mode !== "do" && mode !== "ask")
            return yield* Effect.fail(new ToolInputError('mode must be "do" or "ask".'));
          const delegation = yield* mates.delegate({
            caller,
            targetMateId: mateId ? ProjectId.makeUnsafe(mateId) : null,
            brief,
            requestId,
            ...(mode ? { mode } : {}),
            ...(projectId ? { projectId: ProjectId.makeUnsafe(projectId) } : {}),
            ...(baseRef ? { baseRef } : {}),
            ...(paths.length > 0 ? { paths } : {}),
          });
          return {
            delegationId: delegation.id,
            mateId: delegation.toMateId,
            state: delegation.state,
            ...(delegation.taskIds.length > 0 ? { taskIds: delegation.taskIds } : {}),
            note: delegationNote(delegation),
          };
        }),
      ),
  };

  const delegations: ToolEntry = {
    requiredCapability: "thread:read",
    advertisedTo,
    definition: {
      name: "synara_mate_delegations",
      description:
        "Read the delegations you sent or received: state (sent, working, waiting, completed, failed, cancelled) and results. Only for answering the user; results arrive on their own.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "Read delegations", ...READ_ONLY_TOOL_ANNOTATIONS },
    },
    handler: (_args, context) =>
      run(context, (caller) =>
        mates.listDelegationsFor(caller).pipe(Effect.map((items) => ({ delegations: items }))),
      ),
  };

  const propose: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_propose",
      description:
        "Offer the user a new mate (a card with Create / Not now). Use it only when similar work keeps coming back. The mate exists only after the user presses Create.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: MATE_NAME_MAX_LENGTH },
          role: { type: "string", maxLength: MATE_ROLE_MAX_LENGTH },
          instructions: { type: "string", maxLength: 4_000 },
          projectIds: {
            type: "array",
            items: { type: "string" },
            description: "Projects it works on; omit for every project.",
          },
          paths: {
            type: "array",
            items: { type: "string" },
            description: "Optional repository-relative globs such as apps/web/**.",
          },
          reason: { type: "string", maxLength: 400, description: "One line on why." },
        },
        required: ["name", "role"],
        additionalProperties: false,
      },
      annotations: { title: "Propose a mate", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          yield* context.assertCallerTurnActive();
          const projectIds = Array.isArray(args.projectIds)
            ? args.projectIds.filter((id): id is string => typeof id === "string")
            : null;
          const draft = yield* decodeDraft({
            name: args.name,
            role: args.role,
            ...(typeof args.instructions === "string" ? { instructions: args.instructions } : {}),
            scope: {
              projects: projectIds && projectIds.length > 0 ? projectIds : "all",
              paths: Array.isArray(args.paths)
                ? args.paths.filter((path) => typeof path === "string")
                : [],
            },
          }).pipe(
            Effect.mapError((error) => new ToolInputError(`Invalid mate: ${errorText(error)}`)),
          );
          const reason = readStringArg(args, "reason");
          return yield* mates.propose({ caller, draft, ...(reason ? { reason } : {}) });
        }),
      ),
  };

  const suggest: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_suggest",
      description:
        "Scan a project's folders (no model call) and show the user a card suggesting 1-3 mates for it.",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string" } },
        required: ["projectId"],
        additionalProperties: false,
      },
      annotations: { title: "Suggest mates", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          yield* context.assertCallerTurnActive();
          const projectId = ProjectId.makeUnsafe(
            readStringArg(args, "projectId", { required: true })!,
          );
          const result = yield* mates.suggestForCaller({ caller, projectId });
          return { cardId: result.cardId, drafts: result.drafts.map((draft) => draft.name) };
        }),
      ),
  };

  const addProject: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_add_project",
      description:
        "Add a folder as a Synara project so tasks can run there. Existing projects are returned as they are. A folder that is not a Git repository shows the user a card to make it one first.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute folder path, or one starting with ~." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { title: "Add a project", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          yield* context.assertCallerTurnActive();
          return yield* mates.addProject({
            caller,
            path: readStringArg(args, "path", { required: true })!,
          });
        }),
      ),
  };

  return [list, delegate, delegations, propose, suggest, addProject];
}
