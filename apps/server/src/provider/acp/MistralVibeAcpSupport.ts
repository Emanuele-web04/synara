import * as nodeOs from "node:os";
import * as nodePath from "node:path";

import {
  DEFAULT_MODEL_BY_PROVIDER,
  type MistralVibeModelOptions,
  type ProviderListModelsResult,
  type ProviderModelDescriptor,
} from "@synara/contracts";
import { resolveExecutable } from "@synara/shared/executable";
import { supportsPosixPermissions } from "@synara/shared/filesystemPlatform";
import { expandHomePath } from "@synara/shared/synaraHome";
import type * as Acp from "@agentclientprotocol/sdk";
import { Effect, Layer, Scope, ServiceMap } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as AcpErrors from "./AcpErrors.ts";
import {
  availableAuthMethodIds,
  findSelectConfig,
  flattenConfigOptions,
} from "./AcpConfigOptions.ts";
import { readAcpResumeSessionId } from "./AcpAdapterSessionSupport.ts";
import {
  AcpSessionRuntime,
  messageLooksLikeAuthRequired,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";

export const MISTRAL_VIBE_RESUME_VERSION = 1 as const;

const MISTRAL_VIBE_MODEL_CONFIG_ID = "model";
const MISTRAL_VIBE_THINKING_CONFIG_ID = "thinking";
const MISTRAL_VIBE_BROWSER_AUTH_METHOD_ID = "browser-auth";
const MISTRAL_VIBE_DELEGATED_BROWSER_AUTH_METHOD_ID = "browser-auth-delegated";

export function hasMistralApiKeyEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MISTRAL_API_KEY?.trim());
}

export function explicitMistralVibeModel(model: string | null | undefined): string | undefined {
  const trimmed = model?.trim();
  return trimmed && trimmed !== DEFAULT_MODEL_BY_PROVIDER.mistralVibe ? trimmed : undefined;
}

export interface MistralVibeAcpRuntimeSettings {
  readonly binaryPath?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly instanceId?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly isolationRootDir?: string | undefined;
  readonly model?: string;
  readonly thinkingLevel?: MistralVibeModelOptions["thinkingLevel"];
}

export interface MistralVibeAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "resolveAuthMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly mistralVibeSettings: MistralVibeAcpRuntimeSettings | null | undefined;
  readonly allowInteractiveAuth?: boolean;
}

export interface MistralVibeAcpModelSelectionErrorContext {
  readonly cause: AcpErrors.AcpError;
  readonly method: "session/set_config_option";
}

export interface MistralVibeCliResolutionOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly pathExists?: (path: string) => boolean;
}

export function resolveMistralVibeCliBinaryPath(
  binaryPath?: string | null,
  options: MistralVibeCliResolutionOptions = {},
): string {
  const configured = binaryPath?.trim();
  if (configured) {
    return expandHomePath(configured);
  }
  const name = "vibe-acp";
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const resolved = resolveExecutable(name, { platform, env });
  if (resolved) {
    return resolved;
  }
  if (supportsPosixPermissions(platform)) {
    const localBin = nodePath.join(options.homeDir ?? nodeOs.homedir(), ".local", "bin", name);
    const pathExists =
      options.pathExists ??
      ((candidate: string) => resolveExecutable(candidate, { platform, env }) !== null);
    if (pathExists(localBin)) {
      return localBin;
    }
  }
  return name;
}

export function buildMistralVibeAcpSpawnInput(
  settings: MistralVibeAcpRuntimeSettings | null | undefined,
  cwd: string,
  options: MistralVibeCliResolutionOptions = {},
): AcpSpawnInput {
  return {
    command: resolveMistralVibeCliBinaryPath(settings?.binaryPath, {
      ...options,
      env: options.env ?? { ...process.env, ...settings?.environment },
    }),
    args: [],
    cwd,
    providerEnvironment: {
      driver: "mistralVibe",
      ...(settings?.instanceId !== undefined ? { instanceId: settings.instanceId } : {}),
      ...(settings?.environment !== undefined ? { environment: settings.environment } : {}),
      ...(settings?.homeDir !== undefined ? { homeDir: settings.homeDir } : {}),
      ...(settings?.isolationRootDir !== undefined
        ? { isolationRootDir: settings.isolationRootDir }
        : {}),
    },
    credentialProvider: "mistralVibe",
  };
}

export const resolveMistralVibeAcpAuthMethodId = (
  initializeResult: Acp.InitializeResponse,
): Effect.Effect<string, AcpErrors.AcpError> =>
  Effect.gen(function* () {
    const authMethodIds = availableAuthMethodIds(initializeResult);
    if (authMethodIds.has(MISTRAL_VIBE_BROWSER_AUTH_METHOD_ID)) {
      return MISTRAL_VIBE_BROWSER_AUTH_METHOD_ID;
    }
    if (authMethodIds.has(MISTRAL_VIBE_DELEGATED_BROWSER_AUTH_METHOD_ID)) {
      return MISTRAL_VIBE_DELEGATED_BROWSER_AUTH_METHOD_ID;
    }
    return yield* new AcpErrors.AcpRequestError({
      code: -32602,
      errorMessage:
        "Mistral Vibe ACP authentication is unavailable. Run `vibe` to authenticate locally, or set MISTRAL_API_KEY.",
      data: {
        authMethods: [...authMethodIds],
        detail: "Run `vibe` to authenticate locally, or set MISTRAL_API_KEY.",
      },
    });
  });

const resolveMistralVibeAcpDiscoveryAuthMethodId = (
  _initializeResult: Acp.InitializeResponse,
): Effect.Effect<string, AcpErrors.AcpError> =>
  Effect.fail(
    new AcpErrors.AcpRequestError({
      code: -32602,
      errorMessage:
        "Mistral Vibe ACP model discovery requires authentication. Run `vibe` to authenticate locally, or set MISTRAL_API_KEY.",
    }),
  );

export function normalizeMistralVibeAcpIncomingMessage(message: unknown): unknown {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return message;
  }
  const error = (message as Record<string, unknown>).error;
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return message;
  }
  const requestError = error as Record<string, unknown>;
  if (requestError.code !== -32000 || typeof requestError.message !== "string") {
    return message;
  }
  if (messageLooksLikeAuthRequired(requestError.message)) {
    return message;
  }
  if (!/\b(?:sign in|log in) to mistral\b/iu.test(requestError.message)) {
    return message;
  }
  return {
    ...message,
    error: {
      ...error,
      // Vibe uses JSON-RPC -32000 for UnauthenticatedError, including OIDC's
      // "Sign in to Mistral" wording. Let the shared on-demand auth gate see it.
      message: `Authentication required: ${requestError.message}`,
    },
  };
}

export const makeMistralVibeAcpRuntime = (
  input: MistralVibeAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, AcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const spawn = yield* Effect.try({
      try: () => buildMistralVibeAcpSpawnInput(input.mistralVibeSettings, input.cwd),
      catch: (cause) =>
        new AcpErrors.AcpSpawnError({
          command: input.mistralVibeSettings?.binaryPath?.trim() || "vibe-acp",
          cause,
        }),
    });
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn,
        // Avoid a browser flow when Vibe's saved login/API key already works.
        authPolicy: "on-demand",
        resolveAuthMethodId:
          input.allowInteractiveAuth === false
            ? resolveMistralVibeAcpDiscoveryAuthMethodId
            : resolveMistralVibeAcpAuthMethodId,
        normalizeIncomingMessage: (message) =>
          normalizeMistralVibeAcpIncomingMessage(
            input.normalizeIncomingMessage ? input.normalizeIncomingMessage(message) : message,
          ),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return ServiceMap.getUnsafe(acpContext, AcpSessionRuntime);
  });

export function readMistralVibeResumeSessionId(cursor: unknown): string | undefined {
  return readAcpResumeSessionId(cursor, MISTRAL_VIBE_RESUME_VERSION);
}

export function applyMistralVibeAcpModelSelection<E>(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions" | "setConfigOption">;
  readonly model?: string | null | undefined;
  readonly thinkingLevel?: string | null | undefined;
  readonly mapError: (context: MistralVibeAcpModelSelectionErrorContext) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const model = explicitMistralVibeModel(input.model);
    const thinkingLevel = input.thinkingLevel?.trim();
    if (!model && !thinkingLevel) return;

    const mapError = (cause: AcpErrors.AcpError) =>
      input.mapError({ cause, method: "session/set_config_option" });
    const missingConfig = (configId: string) =>
      mapError(
        new AcpErrors.AcpRequestError({
          code: -32602,
          errorMessage: `Mistral Vibe ACP did not advertise the '${configId}' configuration option.`,
        }),
      );

    let options = yield* input.runtime.getConfigOptions.pipe(Effect.mapError(mapError));
    if (model) {
      const modelConfig = findSelectConfig(options, {
        id: MISTRAL_VIBE_MODEL_CONFIG_ID,
        category: "model",
      });
      if (!modelConfig) return yield* Effect.fail(missingConfig(MISTRAL_VIBE_MODEL_CONFIG_ID));
      yield* input.runtime.setConfigOption(modelConfig.id, model).pipe(Effect.mapError(mapError));
      if (thinkingLevel) {
        // Changing model can change the thinking levels Vibe advertises.
        options = yield* input.runtime.getConfigOptions.pipe(Effect.mapError(mapError));
      }
    }

    if (thinkingLevel) {
      const thinkingConfig = findSelectConfig(options, {
        id: MISTRAL_VIBE_THINKING_CONFIG_ID,
        category: "thought_level",
      });
      if (!thinkingConfig) {
        return yield* Effect.fail(missingConfig(MISTRAL_VIBE_THINKING_CONFIG_ID));
      }
      yield* input.runtime
        .setConfigOption(thinkingConfig.id, thinkingLevel)
        .pipe(Effect.mapError(mapError));
    }
  });
}

export function readMistralVibeAcpCurrentModel(
  runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions">,
): Effect.Effect<string | undefined, AcpErrors.AcpError> {
  return runtime.getConfigOptions.pipe(
    Effect.map((options) => {
      const modelConfig = findSelectConfig(options, {
        id: MISTRAL_VIBE_MODEL_CONFIG_ID,
        category: "model",
      });
      return modelConfig?.currentValue.trim() || undefined;
    }),
  );
}

function modelThinkingLevels(model: Acp.SessionConfigSelectOption): ReadonlyArray<string> {
  const levels = model._meta?.thinking_levels;
  if (!Array.isArray(levels)) return [];
  return levels.flatMap((level) => {
    if (typeof level !== "string") return [];
    const trimmed = level.trim();
    return trimmed ? [trimmed] : [];
  });
}

function buildMistralVibeModelDescriptor(input: {
  readonly model: Acp.SessionConfigSelectOption;
  readonly currentModel: string;
  readonly thinkingConfig:
    | Extract<Acp.SessionConfigOption, { readonly type: "select" }>
    | undefined;
}): ProviderModelDescriptor {
  const currentThinkingOptions = input.thinkingConfig
    ? flattenConfigOptions(input.thinkingConfig.options)
    : [];
  const isCurrentModel = input.model.value === input.currentModel;
  const advertisedLevels = modelThinkingLevels(input.model);
  const levels =
    advertisedLevels.length > 0
      ? advertisedLevels
      : isCurrentModel
        ? currentThinkingOptions.map((option) => option.value)
        : [];
  const efforts = levels.map((value) => {
    const option = currentThinkingOptions.find((candidate) => candidate.value === value);
    const effort: { value: string; label: string; description?: string } = {
      value,
      label: option?.name ?? value.charAt(0).toUpperCase() + value.slice(1),
    };
    if (option?.description) effort.description = option.description;
    return effort;
  });
  const currentValue = isCurrentModel ? input.thinkingConfig?.currentValue : undefined;

  return {
    slug: input.model.value,
    name: input.model.name,
    ...(input.model.description ? { description: input.model.description } : {}),
    supportedReasoningEfforts: efforts,
    ...(efforts.length > 0
      ? {
          optionDescriptors: [
            {
              id: "thinkingLevel",
              label: input.thinkingConfig?.name ?? "Thinking",
              type: "select" as const,
              options: efforts.map((effort) => {
                const option: { id: string; label: string; description?: string } = {
                  id: effort.value,
                  label: effort.label,
                };
                if (effort.description) option.description = effort.description;
                return option;
              }),
              ...(currentValue ? { currentValue } : {}),
            },
          ],
        }
      : {}),
    ...(currentValue ? { defaultReasoningEffort: currentValue } : {}),
    supportsFastMode: false,
    supportsThinkingToggle: false,
  };
}

export function discoverMistralVibeAcpModels(
  runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions">,
): Effect.Effect<ProviderListModelsResult, AcpErrors.AcpError> {
  return Effect.gen(function* () {
    const options = yield* runtime.getConfigOptions;
    const modelConfig = findSelectConfig(options, {
      id: MISTRAL_VIBE_MODEL_CONFIG_ID,
      category: "model",
    });
    if (!modelConfig) {
      return yield* new AcpErrors.AcpRequestError({
        code: -32602,
        errorMessage: "Mistral Vibe ACP did not advertise a model configuration option.",
      });
    }
    const thinkingConfig = findSelectConfig(options, {
      id: MISTRAL_VIBE_THINKING_CONFIG_ID,
      category: "thought_level",
    });
    const advertisedModels = flattenConfigOptions(modelConfig.options);
    const models = [
      ...advertisedModels.filter((model) => model.value === modelConfig.currentValue),
      ...advertisedModels.filter((model) => model.value !== modelConfig.currentValue),
    ].map((model) =>
      buildMistralVibeModelDescriptor({
        model,
        currentModel: modelConfig.currentValue,
        thinkingConfig,
      }),
    );
    return {
      models,
      source: "mistral-vibe-acp",
      cached: false,
    } satisfies ProviderListModelsResult;
  });
}
