// FILE: mateTools.ts
// Purpose: SynMate's gateway tools for mate chats: the roster, delegation to another mate, delegation
//          status, linked workspaces, task PR approval, mate proposals and suggestions, and adding projects.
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
import type { MateCaller, MateServiceShape } from "../mates/Services/MateService.ts";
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

  const requestPr: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_request_pr",
      description:
        "When the user asks for a PR from a finished Mate task, use its existing worker thread. Returns the linked PR or requests the user's approval in the owning mate's chat. This call never pushes, opens a PR by itself or starts a task. On refusal report the blocker.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string", description: "Existing task worker thread ID." },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      annotations: { title: "Request task PR approval", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          const threadId = yield* Effect.try({
            try: () => ThreadId.makeUnsafe(readStringArg(args, "threadId", { required: true })!),
            catch: (error) => new ToolInputError(errorText(error)),
          });
          yield* context.assertCallerTurnActive();
          return yield* mates.requestTaskPr({
            caller,
            threadId,
            assertActive: context.assertCallerTurnActive,
          });
        }),
      ),
  };

  const workspace: ToolEntry = {
    requiredCapability: "thread:read",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_workspace",
      description:
        "Verify the exact local checkout of one linked project in your scope before working directly in this chat. Returns the workspace root, local Git state and the number of active Hub workers on the project. Pass the exact projectId from synara_list_projects. This does not grant filesystem access; edits and commands still use your provider's tools and permissions.",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string", description: "Exact linked project ID." } },
        required: ["projectId"],
        additionalProperties: false,
      },
      annotations: { title: "Inspect the linked workspace", ...READ_ONLY_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      run(context, (caller) =>
        Effect.gen(function* () {
          yield* context.assertCallerTurnActive();
          const projectId = yield* Effect.try({
            try: () => ProjectId.makeUnsafe(readStringArg(args, "projectId", { required: true })!),
            catch: (error) => error,
          });
          const result = yield* mates.workspaceForCaller({ caller, projectId });
          yield* context.assertCallerTurnActive();
          return result;
        }),
      ),
  };

  const delegate: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    advertisedTo,
    definition: {
      name: "synara_mate_delegate",
      description:
        "Delegate when requested or when a specialist helps. Handle simple actions and existing task follow-ups directly. It receives your brief plus the user's original request as a message in its chat, works directly or starts tasks, and Synara reports the result back to you as a 'Mates report' message: do not poll. Pass projectId (and baseRef) to name the project and branch it works in. Without mateId, pass projectId (and paths) and Synara picks the mate that owns that work. Reuse the same requestId when retrying. At most 4 per turn; chains stop at 3 mates and never return to a mate already in the chain.",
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
          projectId: {
            type: "string",
            description:
              "The project the work runs in, named in the brief; also picks the mate without mateId.",
          },
          baseRef: {
            type: "string",
            description:
              "The branch its task should start from, named in the brief, to build on an earlier task's work.",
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
          const projectId = readStringArg(args, "projectId")?.trim();
          const baseRef = readStringArg(args, "baseRef")?.trim();
          const paths = readPathsArg(args.paths);
          if (!brief.trim()) return yield* Effect.fail(new ToolInputError("The brief is empty."));
          const delegation = yield* mates.delegate({
            caller,
            targetMateId: mateId ? ProjectId.makeUnsafe(mateId) : null,
            brief,
            requestId,
            ...(projectId ? { projectId: ProjectId.makeUnsafe(projectId) } : {}),
            ...(baseRef ? { baseRef } : {}),
            ...(paths.length > 0 ? { paths } : {}),
          });
          return {
            delegationId: delegation.id,
            mateId: delegation.toMateId,
            state: delegation.state,
            note:
              delegation.state === "awaiting-start"
                ? "This mate asks before starting: the user sees Start / Not now. Tell the user it waits for their Start."
                : "Sent. The result comes back as a Mates report; tell the user in one line who is on it.",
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
        "Offer the user a new mate (a card with Create / Not now). Use it only when similar work keeps coming back. The mate exists only after the user presses Create. existingMate in the result means a mate with that name already exists.",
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

  return [list, workspace, requestPr, delegate, delegations, propose, suggest, addProject];
}
