import { ThreadId, type OrchestrationThreadShell } from "@synara/contracts";
import { Cause, Deferred, Effect, Exit, Fiber, Option } from "effect";

import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { AgentGatewayShape } from "./Services/AgentGateway.ts";
import type { AgentGatewayCredentialsShape } from "./Services/AgentGatewayCredentials.ts";
import type { AgentGatewayCapability } from "./Services/AgentGatewaySessionRegistry.ts";
import { extractBearerToken } from "./bearerToken.ts";
import {
  compactCodeModeReply,
  executeGatewayCode,
  toolResultValue,
  CODE_MODE_TOOL_DEFINITIONS,
  RUN_CODE_TOOL_NAME,
} from "./codeModeTool.ts";
import {
  buildMcpInitializeResult,
  jsonRpcError,
  jsonRpcResult,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  mcpToolResultError,
  mcpToolResultJson,
  parseMcpMessage,
  type JsonRpcId,
  type JsonRpcRequest,
  type McpToolCallResult,
} from "./protocol.ts";
import { sanitizeToolInputSchema } from "./sanitizeToolInputSchema.ts";
import {
  filterToolsByCapability,
  GatewayToolError,
  gatewayToolErrorResult,
  type ToolContext,
  type ToolEntry,
} from "./toolRuntime.ts";
import { errorText } from "./toolInput.ts";
import {
  advertisesToolFallback,
  CALL_TOOL_TOOL_NAME,
  FIND_TOOLS_TOOL_NAME,
  isToolFallbackName,
  matchToolsForQuery,
  TOOL_FALLBACK_DEFINITIONS,
} from "./toolFallback.ts";

const MCP_MAX_BATCH_MESSAGES = 50;

type McpJsonRpcResponse = Record<string, unknown>;

type McpResponseSlot =
  | { readonly kind: "immediate"; readonly response: McpJsonRpcResponse }
  | {
      readonly kind: "request";
      readonly fiber: Fiber.Fiber<McpJsonRpcResponse, never>;
    }
  | { readonly kind: "none" };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Whether a browser call has to wait for the previous one inside a program. The
 * in-app browser is reached through a script, so every one of its calls stays in
 * the input queue: a read can refresh refs or capture the result of a preceding
 * click. The Synara Browser family names one operation per call, so its read-only
 * operations are independent reads.
 */
export function browserCallControlsInput(name: string, tool: ToolEntry | undefined): boolean {
  if (tool === undefined || tool.requiredCapability !== "browser:control") return false;
  if (name.startsWith("browser_")) return true;
  return tool.definition.annotations?.readOnlyHint !== true;
}

function invalidRequestResponse(
  status: number,
  message: string,
  id: JsonRpcId = null,
): { readonly status: number; readonly body: McpJsonRpcResponse } {
  return {
    status,
    body: jsonRpcError(id, JSON_RPC_INVALID_REQUEST, message),
  };
}

/**
 * Authority 401s: the credential itself is unusable, so there is no tool call
 * to deny and `onCapabilityDenied` must never fire from these paths. Each body
 * carries a machine-readable `data.code` plus the retry rule in prose:
 *
 * - `revoked-token`: missing, revoked, or invalid credential. Do not retry
 *   with the same token; revoke the lease and re-lease a fresh session.
 * - `thread-gone`: the bearer names a thread that no longer exists. Do not
 *   retry; the thread is gone for good.
 * - `provider-mismatch`: a live thread owned by another provider session. Do
 *   not retry with this token; re-lease ownership before calling again.
 */
type AgentGatewayAuthorityFailureCode = "revoked-token" | "thread-gone" | "provider-mismatch";

function invalidSessionResponse(
  code: AgentGatewayAuthorityFailureCode,
  message: string,
  retry: "reauthenticate" | "do-not-retry" | "re-lease",
): { readonly status: number; readonly body: McpJsonRpcResponse } {
  return {
    status: 401,
    body: {
      ...jsonRpcError(null, JSON_RPC_INVALID_REQUEST, message),
      // jsonRpcError shapes only code/message; the structured detail rides in
      // `data` beside them rather than in a second error convention.
      data: { code, retry },
    },
  };
}

function requestIdKey(id: JsonRpcId): string {
  return `${typeof id}:${String(id)}`;
}

export function makeAgentGatewayMcpTransport(input: {
  readonly credentials: AgentGatewayCredentialsShape;
  readonly snapshotQuery: ProjectionSnapshotQueryShape;
  readonly tools: ReadonlyArray<ToolEntry>;
  readonly instructions: string;
  readonly agentCodeMode?: boolean | undefined;
  readonly requireThreadShell: (
    threadId: string,
  ) => Effect.Effect<OrchestrationThreadShell, unknown>;
  // Lets the gateway surface a capability denial to the user (e.g. as a thread
  // activity). Must not fail; the denial response is returned regardless.
  // Fires only for tool-call denials — never for authority 401s, which carry
  // their own structured retry detail instead.
  readonly onCapabilityDenied?: (denial: {
    readonly toolName: string;
    readonly requiredCapability: string;
    readonly callerThreadId: string;
    readonly callerTurnId: string | null;
  }) => Effect.Effect<void>;
  /**
   * Names the computer tool family from the unfiltered input.tools catalog so
   * a caller whose session was never granted computer control still gets a
   * capability_denied (plus the denial hook) when it calls one by name —
   * instead of an Unknown-tool error — even when that tool is absent from the
   * served catalog. Entirely-unknown names still stay INVALID_PARAMS.
   * Mirrors onCapabilityDenied: the call site owns the family (and its
   * capability value); the transport stays generic.
   */
  readonly isComputerToolName?: (toolName: string) => boolean;
  readonly computerControlCapability?: AgentGatewayCapability;
}): AgentGatewayShape["handleMcpPost"] {
  const toolsByName = new Map(input.tools.map((tool) => [tool.definition.name, tool]));
  // Code-mode lists and fuzzy searches need no schemas. Only prepare immutable
  // definitions that are actually returned, and recheck visibility on each request.
  const servedDefinitions = new Map<ToolEntry["definition"], ToolEntry["definition"]>();
  const servedDefinition = (definition: ToolEntry["definition"]): ToolEntry["definition"] => {
    const cached = servedDefinitions.get(definition);
    if (cached) return cached;
    const served = {
      ...definition,
      inputSchema: sanitizeToolInputSchema(definition.inputSchema) as Record<string, unknown>,
    };
    servedDefinitions.set(definition, served);
    return served;
  };
  // Both discovery methods honor caller visibility and current host entitlements.
  // Agent programs can also discover tools omitted from older catalogs.
  const listableDefinitions = (context: Omit<ToolContext, "jsonRpcRequestId">) =>
    Effect.filter(
      filterToolsByCapability(input.tools, context.callerCapabilities).filter(
        (tool) =>
          (input.agentCodeMode === true || tool.discoveryOnly !== true) &&
          tool.unavailable?.() == null,
      ),
      (tool) =>
        tool.advertisedTo
          ? tool.advertisedTo(context).pipe(Effect.orElseSucceed(() => false))
          : Effect.succeed(true),
    ).pipe(Effect.map((tools) => tools.map((tool) => tool.definition)));
  const findTools = Effect.fnUntraced(function* (
    args: Record<string, unknown>,
    context: Omit<ToolContext, "jsonRpcRequestId">,
  ) {
    const definitions = yield* listableDefinitions(context);
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (input.agentCodeMode) {
      if (!query) {
        return compactCodeModeReply({
          hint: "Search by purpose or exact tool name. An exact match returns its input schema.",
        });
      }
      const matches = matchToolsForQuery(definitions, query);
      const exact = matches.find(
        (definition) => definition.name.toLowerCase() === query.toLowerCase(),
      );
      if (!exact) {
        return compactCodeModeReply({
          tools: matches.map(({ name, description }) => ({
            name,
            description: description.slice(0, 160),
          })),
        });
      }
      const { name, description, inputSchema } = servedDefinition(exact);
      const fields = asRecord(inputSchema.properties) ?? {};
      const field = typeof args.field === "string" ? args.field.trim() : "";
      if (field) {
        const schema = field.split(".").reduce<unknown>((schema, part) => {
          const node = asRecord(schema);
          const properties =
            asRecord(node?.properties) ?? asRecord(asRecord(node?.items)?.properties);
          return properties && Object.hasOwn(properties, part) ? properties[part] : undefined;
        }, inputSchema);
        return compactCodeModeReply({ name, field, schema: schema ?? null });
      }
      const definition = compactCodeModeReply({ tools: [{ name, description, inputSchema }] });
      if (definition.isError !== true) return definition;
      return compactCodeModeReply({
        tools: [
          {
            name,
            description: description.slice(0, 160),
            fields: Object.keys(fields),
            required: inputSchema.required,
          },
        ],
        hint: "Request field to inspect one tool argument.",
      });
    }
    if (query.length === 0) {
      return mcpToolResultJson({ names: definitions.map((definition) => definition.name) });
    }
    const tools = matchToolsForQuery(definitions, query).map((definition) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: servedDefinition(definition).inputSchema,
    }));
    return tools.length > 0
      ? mcpToolResultJson({ tools })
      : mcpToolResultError(
          `No Synara tool matches "${query}". Call ${FIND_TOOLS_TOOL_NAME} without a query to list every name.`,
        );
  });
  const handleRequest = (
    request: JsonRpcRequest,
    context: Omit<ToolContext, "jsonRpcRequestId">,
    onOperation?: (tool: string, failed: boolean) => void,
  ): Effect.Effect<McpJsonRpcResponse, unknown> =>
    Effect.gen(function* () {
      switch (request.method) {
        case "initialize":
          yield* Effect.logDebug("agent_gateway.mcp.initialized", {
            provider: context.callerProvider,
            threadId: context.callerThreadId,
          });
          return jsonRpcResult(
            request.id,
            buildMcpInitializeResult({
              requestedProtocolVersion: request.params.protocolVersion,
              serverVersion: "1.0.0",
              instructions: input.instructions,
            }),
          );
        case "ping":
          return jsonRpcResult(request.id, {});
        case "tools/list": {
          yield* Effect.logDebug("agent_gateway.mcp.catalog_served", {
            provider: context.callerProvider,
            threadId: context.callerThreadId,
          });
          return jsonRpcResult(request.id, {
            // Discovery-only tools stay callable by exact name — toolsByName
            // is built from the unfiltered catalog — but do not advertise.
            tools: input.agentCodeMode
              ? CODE_MODE_TOOL_DEFINITIONS
              : [
                  ...(yield* listableDefinitions(context)).map(servedDefinition),
                  // Clients that drop large tools get the find-and-call fallback.
                  ...(advertisesToolFallback(context.callerProvider)
                    ? TOOL_FALLBACK_DEFINITIONS
                    : []),
                ],
          });
        }
        case "tools/call": {
          const toolName = request.params.name;
          if (typeof toolName !== "string") {
            return jsonRpcError(request.id, JSON_RPC_INVALID_PARAMS, "Missing tool name.");
          }
          const readCallerAuthorityError = () =>
            context.assertCallerTurnActive().pipe(
              Effect.match({
                onFailure: (error) => error,
                onSuccess: () => null,
              }),
            );
          const capabilityDeniedResult = (requiredCapability: string) =>
            jsonRpcResult(
              request.id,
              gatewayToolErrorResult(
                new GatewayToolError(
                  "capability_denied",
                  `This provider session is not authorized for ${requiredCapability}.`,
                  { requiredCapability },
                ),
              ),
            );
          if (input.agentCodeMode && toolName === RUN_CODE_TOOL_NAME) {
            const authorityError = yield* readCallerAuthorityError();
            if (authorityError !== null) {
              return jsonRpcResult(request.id, gatewayToolErrorResult(authorityError));
            }
            // Ordered by invocation, bounded by the interpreter's call limit.
            const toolCalls: Array<{ tool: string; status: "failed" | "completed" }> = [];
            let stopped = false;
            const controlsInput = (name: string) => {
              const tool = toolsByName.get(name);
              return (
                input.isComputerToolName?.(name) === true ||
                tool?.requiredCapability === "device:control" ||
                browserCallControlsInput(name, tool)
              );
            };
            const ordered = (name: string) =>
              controlsInput(name) ||
              toolsByName.get(name)?.definition.annotations?.readOnlyHint !== true;
            const result = yield* executeGatewayCode({
              ordered,
              onResultLost: (name) => {
                if (controlsInput(name)) stopped = true;
              },
              code: asRecord(request.params.arguments)?.code,
              find: (query, field) =>
                Effect.gen(function* () {
                  const stillActive = yield* readCallerAuthorityError();
                  if (stillActive !== null) return gatewayToolErrorResult(stillActive);
                  return yield* findTools({ query, field }, context);
                }),
              invoke: (name, args, sequence, onApprovalWait) =>
                Effect.gen(function* () {
                  if (stopped && ordered(name)) {
                    return mcpToolResultError(
                      "An earlier operation failed or consent was denied. Check the current state before starting a new program.",
                    );
                  }
                  // Nested calls must reach the same capability denial and audit hooks as
                  // direct requests. Transport entry points cannot call themselves.
                  if (name === RUN_CODE_TOOL_NAME || isToolFallbackName(name)) {
                    return mcpToolResultError(
                      "Use tools.find or call a catalog operation directly.",
                    );
                  }
                  const stillActive = yield* readCallerAuthorityError();
                  if (stillActive !== null) return gatewayToolErrorResult(stillActive);
                  const dispatched = yield* handleRequest(
                    {
                      ...request,
                      id: JSON.stringify([request.id, "code-mode", sequence]),
                      params: { name, arguments: args },
                    },
                    {
                      ...context,
                      codeModeKeyboard: { windowId: undefined },
                      onApprovalWait: (decision) => {
                        onApprovalWait(decision);
                        void decision.then(
                          (answer) => {
                            if (
                              answer !== true &&
                              answer !== "accept" &&
                              asRecord(answer)?.status !== "saved"
                            )
                              stopped = true;
                          },
                          () => {
                            stopped = true;
                          },
                        );
                      },
                    },
                    (tool, failed) => {
                      // A caller lacking the capability never reached the handler.
                      // A failed input or observation invalidates later actions, even
                      // if the script catches the failure or ignores the result.
                      if (failed && controlsInput(tool)) stopped = true;
                      if (tool.length <= 128) {
                        toolCalls[sequence - 1] = { tool, status: failed ? "failed" : "completed" };
                      }
                    },
                  );
                  const error = asRecord(dispatched.error);
                  return error
                    ? mcpToolResultError(String(error.message ?? "Tool call failed."))
                    : (dispatched.result as McpToolCallResult);
                }),
            });
            // Pi preserves MCP metadata in its tool details, outside model-facing content.
            if (context.callerProvider === "pi" && toolCalls.length > 0) {
              return jsonRpcResult(request.id, {
                ...result,
                _meta: { toolCalls: toolCalls.filter(Boolean) },
              });
            }
            return jsonRpcResult(request.id, result);
          }
          // Direct calls keep the same authorization and audit path.
          if (toolName === FIND_TOOLS_TOOL_NAME) {
            return jsonRpcResult(
              request.id,
              yield* findTools(asRecord(request.params.arguments) ?? {}, context),
            );
          }
          if (toolName === CALL_TOOL_TOOL_NAME) {
            const fallbackArgs = asRecord(request.params.arguments) ?? {};
            const targetName = fallbackArgs.name;
            if (typeof targetName !== "string" || targetName.trim().length === 0) {
              return jsonRpcResult(
                request.id,
                mcpToolResultError(`${CALL_TOOL_TOOL_NAME} needs the exact tool name in "name".`),
              );
            }
            if (isToolFallbackName(targetName) || targetName === RUN_CODE_TOOL_NAME) {
              return jsonRpcResult(
                request.id,
                mcpToolResultError(`${CALL_TOOL_TOOL_NAME} cannot call ${targetName}.`),
              );
            }
            // Re-enter tools/call with the real name so every gate, hook and
            // audit record sees the target tool, never the fallback.
            const dispatched = yield* handleRequest(
              {
                ...request,
                params: { name: targetName, arguments: fallbackArgs.arguments ?? {} },
              },
              context,
            );
            const dispatchError = asRecord(dispatched.error);
            // An unknown name is a JSON-RPC error on direct calls; through the
            // fallback the model gets it as a tool result it can act on.
            return dispatchError
              ? jsonRpcResult(
                  request.id,
                  mcpToolResultError(
                    `${String(dispatchError.message ?? "Tool call failed.")} Call ${FIND_TOOLS_TOOL_NAME} to list tool names.`,
                  ),
                )
              : dispatched;
          }
          const tool = toolsByName.get(toolName);
          if (!tool) {
            // Entirely-unknown names stay INVALID_PARAMS — except a computer
            // tool the caller's session was never granted: that is a
            // capability truth, not a typo, so it denies like a known one.
            const computerControlCapability = input.computerControlCapability;
            if (
              computerControlCapability === undefined ||
              context.callerCapabilities.has(computerControlCapability) ||
              input.isComputerToolName?.(toolName) !== true
            ) {
              return jsonRpcError(
                request.id,
                JSON_RPC_INVALID_PARAMS,
                `Unknown tool "${toolName}".`,
              );
            }
            // Computer tools need an active turn: an inactive turn reports the
            // authority error and never fires the denial hook.
            const authorityError = yield* readCallerAuthorityError();
            if (authorityError !== null) {
              return jsonRpcResult(request.id, gatewayToolErrorResult(authorityError));
            }
            if (input.onCapabilityDenied) {
              yield* input.onCapabilityDenied({
                toolName,
                requiredCapability: computerControlCapability,
                callerThreadId: context.callerThreadId,
                callerTurnId: context.callerTurnId,
              });
            }
            return capabilityDeniedResult(computerControlCapability);
          }
          const unavailable = tool.unavailable?.();
          if (unavailable) {
            return jsonRpcResult(request.id, gatewayToolErrorResult(unavailable));
          }
          const rawArgs = request.params.arguments;
          const args = asRecord(rawArgs) ?? {};
          // Turn-active first: an inactive turn reports the authority error
          // and never fires the denial hook, even for a tool whose capability
          // the caller also lacks.
          if (tool.requiresActiveTurn) {
            const authorityError = yield* readCallerAuthorityError();
            if (authorityError !== null) {
              return jsonRpcResult(request.id, gatewayToolErrorResult(authorityError));
            }
          }
          const requiredCapability = tool.requiredCapability;
          if (!context.callerCapabilities.has(requiredCapability)) {
            if (input.onCapabilityDenied) {
              yield* input.onCapabilityDenied({
                toolName,
                requiredCapability,
                callerThreadId: context.callerThreadId,
                callerTurnId: context.callerTurnId,
              });
            }
            return capabilityDeniedResult(requiredCapability);
          }
          if (input.agentCodeMode && tool.advertisedTo) {
            const visible = yield* tool
              .advertisedTo(context)
              .pipe(Effect.orElseSucceed(() => false));
            if (tool.requiresActiveTurn) {
              const authorityError = yield* readCallerAuthorityError();
              if (authorityError !== null) {
                return jsonRpcResult(request.id, gatewayToolErrorResult(authorityError));
              }
            }
            if (!visible) {
              return jsonRpcResult(
                request.id,
                mcpToolResultError("Tool unavailable for this session."),
              );
            }
          }
          const invocationContext: ToolContext = {
            ...context,
            jsonRpcRequestId: request.id,
          };
          const result = yield* Effect.suspend(() => tool.handler(args, invocationContext)).pipe(
            Effect.catchDefect((defect) => Effect.succeed(mcpToolResultError(errorText(defect)))),
          );
          // computer_run preserves partial results even when a required step
          // stopped the batch. A program must not send more input in that case.
          // An explicit continue_on_error leaves stopped false.
          if (
            onOperation &&
            tool.definition.name === "computer_run" &&
            asRecord(toolResultValue(result))?.stopped === true
          ) {
            onOperation(tool.definition.name, true);
            return jsonRpcResult(request.id, { ...result, isError: true });
          }
          // Use only catalog names after all permission and visibility checks pass.
          onOperation?.(tool.definition.name, result.isError === true);
          return jsonRpcResult(request.id, result);
        }
        default:
          return jsonRpcError(
            request.id,
            JSON_RPC_METHOD_NOT_FOUND,
            `Method "${request.method}" is not supported.`,
          );
      }
    });

  return (requestInput) =>
    Effect.gen(function* () {
      const token = extractBearerToken(requestInput.authorizationHeader);
      const callerSession = token ? input.credentials.verifySession(token) : null;
      if (!token || !callerSession) {
        return invalidSessionResponse(
          "revoked-token",
          "caller_session_inactive: Missing, revoked, or invalid provider-session credential. Do not retry with this token; revoke the lease and re-lease a fresh provider session.",
          "reauthenticate",
        );
      }
      const callerThreadId = callerSession.threadId;
      const callerThread = yield* input.snapshotQuery
        .getThreadShellById(ThreadId.makeUnsafe(callerThreadId))
        .pipe(Effect.catch(() => Effect.succeed(Option.none())));
      if (Option.isNone(callerThread)) {
        return invalidSessionResponse(
          "thread-gone",
          "Bearer token refers to a thread that no longer exists. Do not retry; the thread is gone.",
          "do-not-retry",
        );
      }
      const liveProvider = callerThread.value.session?.providerName;
      if ((liveProvider ?? callerThread.value.modelSelection.provider) !== callerSession.provider) {
        return invalidSessionResponse(
          "provider-mismatch",
          "caller_session_inactive: Provider session no longer owns this thread. Do not retry with this token; re-lease thread ownership before calling again.",
          "re-lease",
        );
      }
      const callerWriteAuthority =
        callerThread.value.latestTurn?.state === "running"
          ? input.credentials.bindWriteAuthority(token, callerThread.value.latestTurn.turnId)
          : null;
      const assertCallerTurnActive = () =>
        Effect.gen(function* () {
          if (callerWriteAuthority === null) {
            return yield* Effect.fail(
              new GatewayToolError(
                "caller_turn_inactive",
                "This Synara write was rejected because this credential had no write authority for the exact active turn when the MCP request arrived.",
                {
                  callerThreadId,
                  latestTurnId: callerThread.value.latestTurn?.turnId ?? null,
                },
              ),
            );
          }
          if (!input.credentials.verifyWriteAuthority(callerWriteAuthority)) {
            return yield* Effect.fail(
              new GatewayToolError(
                "caller_session_inactive",
                "This Synara write was rejected because its provider-session authority is no longer active.",
                { callerThreadId },
              ),
            );
          }
          const caller = yield* input
            .requireThreadShell(callerThreadId)
            .pipe(
              Effect.mapError(
                (error) =>
                  new GatewayToolError(
                    "caller_turn_inactive",
                    "This Synara write was rejected because the caller thread could no longer be verified.",
                    { callerThreadId, error: errorText(error) },
                  ),
              ),
            );
          if (
            caller.latestTurn?.state !== "running" ||
            caller.latestTurn.turnId !== callerWriteAuthority.turnId
          ) {
            return yield* Effect.fail(
              new GatewayToolError(
                "caller_turn_inactive",
                "This Synara write was rejected because the turn that received this MCP request is no longer active. In-flight requests cannot inherit authority from a later turn.",
                {
                  callerThreadId,
                  authorizedTurnId: callerWriteAuthority.turnId,
                  latestTurnId: caller.latestTurn?.turnId ?? null,
                  latestTurnState: caller.latestTurn?.state ?? null,
                },
              ),
            );
          }
        });
      const context: Omit<ToolContext, "jsonRpcRequestId"> = {
        principal: {
          kind: "provider-session",
          sessionKey: callerSession.sessionKey,
          threadId: callerThreadId,
          provider: callerSession.provider,
          turnId: callerWriteAuthority?.turnId ?? null,
        },
        callerThreadId,
        // The nickname first: a subagent that has one is known by it, and its
        // title describes the work rather than who is doing it.
        callerThreadLabel: callerThread.value.subagentNickname ?? callerThread.value.title ?? null,
        callerSessionKey: callerSession.sessionKey,
        callerProvider: callerSession.provider,
        callerCapabilities: callerSession.capabilities,
        callerTurnId: callerWriteAuthority?.turnId ?? null,
        assertCallerTurnActive,
      };

      const rawMessages = Array.isArray(requestInput.body)
        ? requestInput.body
        : [requestInput.body];
      if (rawMessages.length === 0) {
        return invalidRequestResponse(400, "Empty JSON-RPC batch.");
      }
      if (rawMessages.length > MCP_MAX_BATCH_MESSAGES) {
        return invalidRequestResponse(
          400,
          `JSON-RPC batches may contain at most ${MCP_MAX_BATCH_MESSAGES} messages.`,
        );
      }
      const parsedMessages = rawMessages.map(parseMcpMessage);
      const requestIds = new Set<string>();
      for (const parsed of parsedMessages) {
        if (parsed.kind !== "request") continue;
        const key = requestIdKey(parsed.request.id);
        if (requestIds.has(key)) {
          return invalidRequestResponse(
            400,
            `Duplicate JSON-RPC request id ${JSON.stringify(parsed.request.id)} in one batch.`,
            parsed.request.id,
          );
        }
        requestIds.add(key);
      }
      const responseSlots: McpResponseSlot[] = [];
      const cancellationRequestIds: Array<string | number> = [];

      // Start every request before awaiting any of them. Apart from avoiding
      // head-of-line blocking for ordinary batches, this guarantees that a
      // cancellation notification in the same batch can see its target even
      // when the notification appears first.
      for (const parsed of parsedMessages) {
        switch (parsed.kind) {
          case "request": {
            const registered = yield* Deferred.make<void>();
            let unregister: () => void = () => undefined;
            let requestStarted = false;
            let cancellationRequested = false;
            const requestEffect = Deferred.await(registered).pipe(
              Effect.andThen(handleRequest(parsed.request, context)),
              Effect.catch((error) =>
                Effect.succeed(
                  jsonRpcResult(parsed.request.id, mcpToolResultError(errorText(error))),
                ),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  unregister();
                }),
              ),
            );
            const fiber = yield* requestEffect.pipe(Effect.forkChild({ startImmediately: true }));
            unregister = input.credentials.registerInFlightRequest({
              sessionKey: callerSession.sessionKey,
              turnId: context.callerTurnId,
              requestId: parsed.request.id,
              cancel: () => {
                cancellationRequested = true;
                if (!requestStarted) return Promise.resolve();
                return new Promise<void>((resolve) => {
                  // Avoid interrupting re-entrantly while an async Effect is
                  // still installing its AbortController finalizer. The fiber
                  // observer is the cleanup barrier returned to Stop.
                  queueMicrotask(() => {
                    if (fiber.pollUnsafe() !== undefined) {
                      resolve();
                      return;
                    }
                    fiber.addObserver(() => resolve());
                    fiber.interruptUnsafe();
                  });
                });
              },
            });
            if (cancellationRequested) {
              // A terminal-turn tombstone cancelled this request during
              // registration. The handler is still fenced behind `registered`,
              // so a direct interruption is safe and no browser work can start.
              fiber.interruptUnsafe();
            } else {
              requestStarted = true;
              yield* Deferred.succeed(registered, undefined);
            }
            responseSlots.push({ kind: "request", fiber });
            break;
          }
          case "notification": {
            if (parsed.notification.method === "notifications/cancelled") {
              const cancelledId = parsed.notification.params.requestId;
              if (typeof cancelledId === "string" || typeof cancelledId === "number") {
                cancellationRequestIds.push(cancelledId);
              }
            }
            responseSlots.push({ kind: "none" });
            break;
          }
          case "response":
            responseSlots.push({ kind: "none" });
            break;
          case "invalid":
            responseSlots.push({
              kind: "immediate",
              response: jsonRpcError(
                parsed.id,
                JSON_RPC_INVALID_REQUEST,
                "Invalid JSON-RPC message.",
              ),
            });
            break;
        }
      }

      for (const cancelledId of cancellationRequestIds) {
        input.credentials.cancelInFlightRequests({
          sessionKey: callerSession.sessionKey,
          requestId: cancelledId,
        });
      }

      const resolvedResponses = yield* Effect.forEach(
        responseSlots,
        (slot) => {
          if (slot.kind === "none") return Effect.succeed(null);
          if (slot.kind === "immediate") return Effect.succeed(slot.response);
          return Fiber.await(slot.fiber).pipe(
            Effect.map((exit) =>
              Exit.match(exit, {
                onFailure: (cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? null
                    : jsonRpcResult(null, mcpToolResultError(Cause.pretty(cause))),
                onSuccess: (response) => response,
              }),
            ),
          );
        },
        { concurrency: "unbounded" },
      );
      const responses = resolvedResponses.filter(
        (response): response is McpJsonRpcResponse => response !== null,
      );
      if (responses.length === 0) return { status: 202 };
      return {
        status: 200,
        body: Array.isArray(requestInput.body) ? responses : responses[0],
      };
    });
}
