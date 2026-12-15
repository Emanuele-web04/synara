import type { Agent, Model, Provider } from "@opencode-ai/sdk/v2";
import { describe, expect, it } from "vitest";

import { OpenCodeRuntimeError, parseOpenCodeCliModelsOutput } from "./opencodeRuntime.ts";
import {
  buildOpenCodeModelContextLimitMap,
  buildOpenCodeModelReasoningVariantMap,
  flattenOpenCodeAgents,
  flattenOpenCodeCliModels,
  flattenOpenCodeCommands,
  flattenOpenCodeModels,
  isUnsupportedOpenCodeCommandListError,
  mergeOpenCodeCliModelDescriptors,
  resolvePreferredOpenCodeModelProviders,
} from "./OpenCodeDiscovery.ts";
import { openCodeV2Inventory } from "./openCodeV2Mapping.ts";

type OpenCodeCommandInput = Parameters<typeof flattenOpenCodeCommands>[0][number];

type TestModelInput = Omit<Partial<Model>, "capabilities"> &
  Pick<Model, "id" | "name"> & {
    readonly capabilities?: Partial<Model["capabilities"]>;
    readonly reasoning_options?: unknown;
  };

function makeProvider(input: {
  id: string;
  name: string;
  source?: Provider["source"];
  env?: ReadonlyArray<string>;
  options?: Record<string, unknown>;
  models?: Record<string, TestModelInput>;
}): Provider {
  return {
    id: input.id,
    name: input.name,
    source: input.source ?? "api",
    env: input.env ? [...input.env] : [],
    options: input.options ?? {},
    models: Object.fromEntries(
      Object.entries(input.models ?? {}).map(([modelId, model]) => [
        modelId,
        makeModel({
          providerID: input.id,
          ...model,
        }),
      ]),
    ),
  };
}

function makeModel(input: Omit<TestModelInput, "providerID"> & Pick<Model, "providerID">): Model {
  const capabilities: Model["capabilities"] = {
    temperature: true,
    reasoning: false,
    attachment: true,
    toolcall: true,
    input: {
      text: true,
      audio: false,
      image: true,
      video: false,
      pdf: true,
    },
    output: {
      text: true,
      audio: false,
      image: false,
      video: false,
      pdf: false,
    },
    interleaved: false,
    ...input.capabilities,
  };

  const model = {
    id: input.id,
    providerID: input.providerID,
    api: input.api ?? { id: "openai", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
    name: input.name,
    capabilities,
    cost: input.cost ?? {
      input: 1,
      output: 1,
      cache: {
        read: 0,
        write: 0,
      },
    },
    limit: input.limit ?? {
      context: 128_000,
      output: 8_192,
    },
    status: input.status ?? "active",
    options: input.options ?? {},
    headers: input.headers ?? {},
    release_date: input.release_date ?? "2026-01-01",
    ...(input.family ? { family: input.family } : {}),
    ...(input.variants ? { variants: input.variants } : {}),
  };
  if (input.reasoning_options !== undefined) {
    Object.assign(model, { reasoning_options: input.reasoning_options });
  }
  return model;
}

describe("resolvePreferredOpenCodeModelProviders", () => {
  it("keeps explicit credential providers and OpenCode-managed providers together", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["cloudflare-ai-gateway", "openai", "opencode"],
          all: [
            makeProvider({
              id: "cloudflare-ai-gateway",
              name: "Cloudflare AI Gateway",
              source: "env",
            }),
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
            }),
            makeProvider({
              id: "opencode",
              name: "OpenCode",
              source: "api",
            }),
          ],
        },
        consoleState: {
          consoleManagedProviders: [],
        },
      },
      credentialProviderIDs: ["openai"],
    });

    expect(providers.map((provider) => provider.id)).toEqual(["openai", "opencode"]);
  });

  it("adds console-managed connected providers to the preferred set", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["cloudflare-ai-gateway", "openai", "opencode", "openrouter"],
          all: [
            makeProvider({
              id: "cloudflare-ai-gateway",
              name: "Cloudflare AI Gateway",
              source: "env",
            }),
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
            }),
            makeProvider({
              id: "opencode",
              name: "OpenCode",
              source: "api",
            }),
            makeProvider({
              id: "openrouter",
              name: "OpenRouter",
              source: "api",
            }),
          ],
        },
        consoleState: {
          consoleManagedProviders: ["openrouter"],
        },
      },
      credentialProviderIDs: ["openai"],
    });

    expect(providers.map((provider) => provider.id)).toEqual(["openai", "opencode", "openrouter"]);
  });

  it("prefers OpenCode-managed providers before generic non-environment providers", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["cloudflare-ai-gateway", "openai", "opencode"],
          all: [
            makeProvider({
              id: "cloudflare-ai-gateway",
              name: "Cloudflare AI Gateway",
              source: "env",
            }),
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
            }),
            makeProvider({
              id: "opencode",
              name: "OpenCode",
              source: "api",
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(providers.map((provider) => provider.id)).toEqual(["opencode"]);
  });

  it("keeps connected config providers with inline apiKey even without auth.json credentials", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["fastapicloud", "opencode"],
          all: [
            makeProvider({
              id: "fastapicloud",
              name: "FastAPI Cloud AI",
              source: "config",
              options: { baseURL: "https://example.invalid/v1", apiKey: "test-key" },
            }),
            makeProvider({
              id: "opencode",
              name: "OpenCode Zen",
              source: "custom",
              env: ["OPENCODE_API_KEY"],
            }),
          ],
        },
        consoleState: null,
      },
      credentialProviderIDs: ["unrelated"],
    });

    expect(providers.map((provider) => provider.id)).toEqual(["fastapicloud", "opencode"]);
  });

  it("falls back to non-environment connected providers when no stronger OpenCode signals exist", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["cloudflare-ai-gateway", "openai", "openrouter"],
          all: [
            makeProvider({
              id: "cloudflare-ai-gateway",
              name: "Cloudflare AI Gateway",
              source: "env",
            }),
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
            }),
            makeProvider({
              id: "openrouter",
              name: "OpenRouter",
              source: "api",
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(providers.map((provider) => provider.id)).toEqual(["openai", "openrouter"]);
  });

  it("falls back to every connected provider when only environment providers are connected", () => {
    const providers = resolvePreferredOpenCodeModelProviders({
      inventory: {
        providerList: {
          connected: ["cloudflare-ai-gateway", "cloudflare-workers-ai"],
          all: [
            makeProvider({
              id: "cloudflare-ai-gateway",
              name: "Cloudflare AI Gateway",
              source: "env",
            }),
            makeProvider({
              id: "cloudflare-workers-ai",
              name: "Cloudflare Workers AI",
              source: "env",
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(providers.map((provider) => provider.id)).toEqual([
      "cloudflare-ai-gateway",
      "cloudflare-workers-ai",
    ]);
  });
});
describe("flattenOpenCodeModels", () => {
  it.each(["constructor", "__proto__"])(
    "keeps a custom provider named %s in the CLI catalog",
    (providerID) => {
      const [model] = flattenOpenCodeCliModels({
        models: [
          {
            slug: providerID + "/test",
            providerID,
            modelID: "test",
            name: "Test",
            variants: [],
            supportedReasoningEfforts: [],
          },
        ],
      });
      expect(model?.upstreamProviderId).toBe(providerID);
      expect(typeof model?.upstreamProviderName).toBe("string");
    },
  );

  it("converts OpenCode CLI model output into grouped model descriptors", () => {
    const models = flattenOpenCodeCliModels({
      models: [
        {
          slug: "openai/gpt-5.4",
          providerID: "openai",
          modelID: "gpt-5.4",
          name: "GPT-5.4",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "opencode/minimax-m2.5-free",
          providerID: "opencode",
          modelID: "minimax-m2.5-free",
          name: "MiniMax M2.5 Free",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "opencode-go/kimi-k2.6",
          providerID: "opencode-go",
          modelID: "kimi-k2.6",
          name: "Kimi K2.6",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "kimi-for-coding/k2p6",
          providerID: "kimi-for-coding",
          modelID: "k2p6",
          name: "K2P6",
          variants: [],
          supportedReasoningEfforts: [
            {
              value: "high",
            },
          ],
          defaultReasoningEffort: "high",
        },
        {
          slug: "github-copilot/claude-sonnet-4.6",
          providerID: "github-copilot",
          modelID: "claude-sonnet-4.6",
          name: "Claude Sonnet 4.6",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "anthropic/claude-sonnet-4-5",
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "google-vertex/gemini-3-pro",
          providerID: "google-vertex",
          modelID: "gemini-3-pro",
          name: "Gemini 3 Pro",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "openrouter/qwen/qwen3-coder",
          providerID: "openrouter",
          modelID: "qwen/qwen3-coder",
          name: "Qwen3 Coder",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "ollama/qwen3-coder:30b",
          providerID: "ollama",
          modelID: "qwen3-coder:30b",
          name: "Qwen3 Coder 30B",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "amazon-bedrock/anthropic-claude-sonnet-4.5",
          providerID: "amazon-bedrock",
          modelID: "anthropic-claude-sonnet-4.5",
          name: "Claude Sonnet 4.5",
          variants: [],
          supportedReasoningEfforts: [],
        },
        {
          slug: "vercel-ai-gateway/xai/grok-code-fast",
          providerID: "vercel-ai-gateway",
          modelID: "xai/grok-code-fast",
          name: "Grok Code Fast",
          variants: [],
          supportedReasoningEfforts: [],
        },
      ],
    });

    expect(models).toEqual([
      {
        slug: "amazon-bedrock/anthropic-claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        upstreamProviderId: "amazon-bedrock",
        upstreamProviderName: "Amazon Bedrock",
      },
      {
        slug: "anthropic/claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        upstreamProviderId: "anthropic",
        upstreamProviderName: "Anthropic",
      },
      {
        slug: "github-copilot/claude-sonnet-4.6",
        name: "Claude Sonnet 4.6",
        upstreamProviderId: "github-copilot",
        upstreamProviderName: "GitHub Copilot",
      },
      {
        slug: "google-vertex/gemini-3-pro",
        name: "Gemini 3 Pro",
        upstreamProviderId: "google-vertex",
        upstreamProviderName: "Google Vertex AI",
      },
      {
        slug: "kimi-for-coding/k2p6",
        name: "K2P6",
        upstreamProviderId: "kimi-for-coding",
        upstreamProviderName: "Kimi For Coding",
        supportedReasoningEfforts: [
          {
            value: "high",
          },
        ],
        defaultReasoningEffort: "high",
      },
      {
        slug: "ollama/qwen3-coder:30b",
        name: "Qwen3 Coder 30B",
        upstreamProviderId: "ollama",
        upstreamProviderName: "Ollama",
      },
      {
        slug: "openai/gpt-5.4",
        name: "GPT-5.4",
        upstreamProviderId: "openai",
        upstreamProviderName: "OpenAI",
      },
      {
        slug: "opencode/minimax-m2.5-free",
        name: "MiniMax M2.5 Free",
        upstreamProviderId: "opencode",
        upstreamProviderName: "OpenCode",
      },
      {
        slug: "opencode-go/kimi-k2.6",
        name: "Kimi K2.6",
        upstreamProviderId: "opencode-go",
        upstreamProviderName: "OpenCode Go",
      },
      {
        slug: "openrouter/qwen/qwen3-coder",
        name: "Qwen3 Coder",
        upstreamProviderId: "openrouter",
        upstreamProviderName: "OpenRouter",
      },
      {
        slug: "vercel-ai-gateway/xai/grok-code-fast",
        name: "Grok Code Fast",
        upstreamProviderId: "vercel-ai-gateway",
        upstreamProviderName: "Vercel AI Gateway",
      },
    ]);
  });

  it("includes upstream provider metadata for grouped OpenCode model menus", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["opencode", "openai"],
          all: [
            makeProvider({
              id: "opencode",
              name: "OpenCode",
              source: "api",
              models: {
                "nemotron-3-super-free": {
                  id: "nemotron-3-super-free",
                  name: "Nemotron 3 Super Free",
                },
              },
            }),
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
              models: {
                "gpt-5": {
                  id: "gpt-5",
                  name: "GPT-5",
                },
              },
            }),
          ],
        },
        consoleState: {
          consoleManagedProviders: ["openai"],
        },
      },
    });

    expect(models).toEqual([
      {
        slug: "openai/gpt-5",
        name: "GPT-5",
        upstreamProviderId: "openai",
        upstreamProviderName: "OpenAI",
        contextWindowOptions: [{ value: "128k", label: "128K", isDefault: true }],
        defaultContextWindow: "128k",
      },
      {
        slug: "opencode/nemotron-3-super-free",
        name: "Nemotron 3 Super Free",
        upstreamProviderId: "opencode",
        upstreamProviderName: "OpenCode",
        contextWindowOptions: [{ value: "128k", label: "128K", isDefault: true }],
        defaultContextWindow: "128k",
      },
    ]);
  });

  it("surfaces reasoning variants as supported thinking levels for OpenCode models", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["openai"],
          all: [
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
              models: {
                "gpt-5.4": {
                  id: "gpt-5.4",
                  name: "GPT-5.4",
                  capabilities: {
                    reasoning: true,
                  },
                  variants: {
                    none: {
                      reasoningEffort: "none",
                    },
                    low: {
                      reasoningEffort: "low",
                    },
                    minimal: {
                      reasoning: {
                        effort: "minimal",
                      },
                    },
                    medium: {
                      reasoningEffort: "medium",
                    },
                    high: {
                      reasoningEffort: "high",
                    },
                    xhigh: {
                      reasoningEffort: "xhigh",
                    },
                    custom: {
                      label: "Do not treat as thinking",
                    },
                  },
                },
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models).toEqual([
      {
        slug: "openai/gpt-5.4",
        name: "GPT-5.4",
        upstreamProviderId: "openai",
        upstreamProviderName: "OpenAI",
        contextWindowOptions: [{ value: "128k", label: "128K", isDefault: true }],
        defaultContextWindow: "128k",
        supportedReasoningEfforts: [
          { value: "none", kind: "level", rank: 1 },
          { value: "minimal", kind: "level", rank: 2 },
          { value: "low", kind: "level", rank: 3 },
          { value: "medium", kind: "level", rank: 4 },
          { value: "high", kind: "level", rank: 5 },
          { value: "xhigh", kind: "level", rank: 6 },
        ],
        defaultReasoningEffort: "medium",
      },
    ]);
  });

  it("matches CLI and server choices for nested defaults, labeled variants and disabled keys", () => {
    const model = {
      id: "sample",
      name: "Sample",
      options: { thinkingConfig: { thinkingLevel: "high" } },
      variants: {
        low: { label: "Quick" },
        deep: { reasoning: { effort: "high" } },
        max: { disabled: true },
        " bad ": {},
      },
    };
    const provider = makeProvider({ id: "google", name: "Google", models: { sample: model } });
    const inventory = { providerList: { connected: ["google"], all: [provider] } };
    const cli = flattenOpenCodeCliModels({
      models: parseOpenCodeCliModelsOutput(`google/sample
${JSON.stringify(model)}`),
    });
    const [server] = flattenOpenCodeModels({ inventory });
    expect(server?.supportedReasoningEfforts).toEqual([
      { value: "low", label: "Quick", kind: "level", rank: 3 },
      { value: "deep", apiEffortValue: "high", kind: "level", rank: 5 },
    ]);
    expect(server?.defaultReasoningEffort).toBe("deep");
    expect(cli[0]?.supportedReasoningEfforts).toEqual(server?.supportedReasoningEfforts);
    expect(cli[0]?.defaultReasoningEffort).toBe("deep");
    const variants = buildOpenCodeModelReasoningVariantMap(inventory).get("google/sample");
    expect(variants?.get("high")).toBe("deep");
    expect(variants?.get("max")).toBeNull();
  });

  it("keeps the variant key for dispatch and the inner effort for rank", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["openai"],
          all: [
            makeProvider({
              id: "openai",
              name: "OpenAI",
              source: "api",
              models: {
                "gpt-5.4": {
                  id: "gpt-5.4",
                  name: "GPT-5.4",
                  options: { reasoningEffort: "high" },
                  variants: {
                    fast: { reasoningEffort: "high" },
                    deep: { reasoningEffort: "xhigh" },
                  },
                },
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models[0]?.supportedReasoningEfforts).toEqual([
      { value: "fast", kind: "level", rank: 5, apiEffortValue: "high" },
      { value: "deep", kind: "level", rank: 6, apiEffortValue: "xhigh" },
    ]);
    expect(models[0]?.defaultReasoningEffort).toBe("fast");
  });

  it("projects canonical V2 reasoning metadata without copying provider request settings", () => {
    const providerList = openCodeV2Inventory(
      [{ id: "openai", name: "OpenAI", activation: "enabled", package: "openai" }],
      [
        {
          id: "gpt-5.4",
          modelID: "gpt-5.4",
          providerID: "openai",
          name: "GPT-5.4",
          settings: { reasoning_effort: " HIGH ", apiKey: "model-secret" },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          variants: [
            { id: "fast", settings: { thinking_config: { thinking_level: "high" } } },
            { id: "deep", settings: { reasoning: { effort: "xhigh", token: "variant-secret" } } },
            {
              id: "custom",
              settings: { reasoningEffort: "configured-secret" },
              headers: { Authorization: "header-secret" },
              body: { effort: "medium", bot: "body-secret" },
            },
          ],
          time: { released: 0 },
          cost: [],
          status: "active",
          enabled: true,
          limit: { context: 200_000, output: 8_192 },
        },
      ],
    );
    expect(providerList.all[0]?.models["gpt-5.4"]).toEqual({
      id: "gpt-5.4",
      name: "GPT-5.4",
      capabilities: { reasoning: true },
      limit: { context: 200_000, output: 8_192 },
      options: { reasoningEffort: "high" },
      variants: {
        fast: { reasoningEffort: "high" },
        deep: { reasoningEffort: "xhigh" },
        custom: {},
      },
    });
    const models = flattenOpenCodeModels({ inventory: { providerList } });
    expect(models[0]?.supportedReasoningEfforts).toEqual([
      { value: "fast", kind: "level", rank: 5, apiEffortValue: "high" },
      { value: "deep", kind: "level", rank: 6, apiEffortValue: "xhigh" },
      { value: "custom", kind: "preset" },
    ]);
    expect(models[0]?.defaultReasoningEffort).toBe("fast");
  });

  it("prefers an exact native key and then the default alias for a shared legacy effort", () => {
    const variants = buildOpenCodeModelReasoningVariantMap({
      providerList: {
        connected: ["openai"],
        all: [
          makeProvider({
            id: "openai",
            name: "OpenAI",
            models: {
              "gpt-5.4": {
                id: "gpt-5.4",
                name: "GPT-5.4",
                options: { reasoningEffort: "deep" },
                variants: {
                  quick: { effort: "low" },
                  low: { thinking: { budgetTokens: 32 } },
                  normal: { effort: "high" },
                  deep: { effort: "high" },
                },
              },
            },
          }),
        ],
      },
    }).get("openai/gpt-5.4");

    expect(variants?.get("low")).toBe("low");
    expect(variants?.get("high")).toBe("deep");
    expect(variants?.get("quick")).toBe("quick");
    expect(variants?.has("unadvertised")).toBe(false);
  });

  it.each([
    { reasoningOptions: [{ type: "budget_tokens", min: 1024, max: 8192 }] },
    { reasoningOptions: [{ type: "effort", values: ["low", "high", "max"] }] },
    { reasoningOptions: null },
  ])("preserves server-normalized variants when raw metadata is %j", ({ reasoningOptions }) => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["anthropic"],
          all: [
            makeProvider({
              id: "anthropic",
              name: "Anthropic",
              source: "api",
              models: {
                "claude-test": makeModel({
                  id: "claude-test",
                  providerID: "anthropic",
                  name: "Claude Test",
                  reasoning_options: reasoningOptions,
                  variants: { high: { thinking: { budgetTokens: 4096 } } },
                }),
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models[0]?.supportedReasoningEfforts).toEqual([
      { value: "high", kind: "level", rank: 5 },
    ]);
  });

  it.each([{ variants: {} }, { variants: { creative: { temperature: 0.9 } } }])(
    "does not restore reasoning disabled in normalized variants: %j",
    ({ variants }) => {
      const models = flattenOpenCodeModels({
        inventory: {
          providerList: {
            connected: ["anthropic"],
            all: [
              makeProvider({
                id: "anthropic",
                name: "Anthropic",
                source: "api",
                models: {
                  "claude-test": makeModel({
                    id: "claude-test",
                    providerID: "anthropic",
                    name: "Claude Test",
                    reasoning_options: [{ type: "effort", values: ["low", "high"] }],
                    variants,
                  }),
                },
              }),
            ],
          },
          consoleState: null,
        },
      });

      expect(models[0]?.supportedReasoningEfforts ?? []).toEqual([]);
    },
  );

  it("surfaces models.dev reasoning_options when normalized variants are absent", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["opencode-go"],
          all: [
            makeProvider({
              id: "opencode-go",
              name: "OpenCode Go",
              source: "api",
              models: {
                "muse-spark-1.3-contributor": {
                  id: "muse-spark-1.3-contributor",
                  name: "Muse Spark 1.3 Contributor",
                  capabilities: {
                    reasoning: true,
                  },
                  reasoning_options: [
                    {
                      type: "effort",
                      values: ["minimal", "low", "medium", "high", "xhigh"],
                    },
                  ],
                },
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models).toEqual([
      {
        slug: "opencode-go/muse-spark-1.3-contributor",
        name: "Muse Spark 1.3 Contributor",
        upstreamProviderId: "opencode-go",
        upstreamProviderName: "OpenCode Go",
        contextWindowOptions: [{ value: "128k", label: "128K", isDefault: true }],
        defaultContextWindow: "128k",
        supportedReasoningEfforts: [
          { value: "minimal", kind: "level", rank: 2 },
          { value: "low", kind: "level", rank: 3 },
          { value: "medium", kind: "level", rank: 4 },
          { value: "high", kind: "level", rank: 5 },
          { value: "xhigh", kind: "level", rank: 6 },
        ],
      },
    ]);
  });

  it("trims upstream provider and model names before exposing runtime models", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["openai"],
          all: [
            makeProvider({
              id: "openai",
              name: " OpenAI ",
              source: "api",
              models: {
                "gpt-5.4": {
                  id: "gpt-5.4",
                  name: " GPT-5.4 ",
                },
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models).toEqual([
      {
        slug: "openai/gpt-5.4",
        name: "GPT-5.4",
        upstreamProviderId: "openai",
        upstreamProviderName: "OpenAI",
        contextWindowOptions: [{ value: "128k", label: "128K", isDefault: true }],
        defaultContextWindow: "128k",
      },
    ]);
  });

  it("prefers OpenCode-managed connected providers when no stronger auth metadata exists", () => {
    const models = flattenOpenCodeModels({
      inventory: {
        providerList: {
          connected: ["opencode", "github-copilot"],
          all: [
            makeProvider({
              id: "opencode",
              name: "OpenCode",
              source: "api",
              models: {
                "glm-4.6": {
                  id: "glm-4.6",
                  name: "GLM 4.6",
                },
              },
            }),
            makeProvider({
              id: "github-copilot",
              name: "GitHub Copilot",
              source: "api",
              models: {
                "claude-opus-4.6": {
                  id: "claude-opus-4.6",
                  name: "Claude Opus 4.6",
                },
              },
            }),
            makeProvider({
              id: "openrouter",
              name: "OpenRouter",
              source: "api",
              models: {
                "qwen/qwen3-coder": {
                  id: "qwen/qwen3-coder",
                  name: "Qwen3 Coder",
                },
              },
            }),
          ],
        },
        consoleState: null,
      },
    });

    expect(models.map((model) => model.slug)).toEqual(["opencode/glm-4.6"]);
  });
});

describe("OpenCode discovery helpers", () => {
  it("maps only positive integer model context limits by canonical slug", () => {
    const inventory = {
      providerList: {
        connected: ["openai"],
        all: [
          makeProvider({
            id: "openai",
            name: "OpenAI",
            models: {
              valid: {
                id: "valid",
                name: "Valid",
                limit: { context: 200_000, output: 8_192 },
              },
              zero: {
                id: "zero",
                name: "Zero",
                limit: { context: 0, output: 8_192 },
              },
              fractional: {
                id: "fractional",
                name: "Fractional",
                limit: { context: 1.5, output: 8_192 },
              },
            },
          }),
        ],
      },
      consoleState: null,
    };

    expect([...buildOpenCodeModelContextLimitMap(inventory)]).toEqual([["openai/valid", 200_000]]);
  });

  it("normalizes visible primary agents and commands without leaking hidden entries", () => {
    const agents = flattenOpenCodeAgents([
      {
        name: "project-review",
        mode: "primary",
        hidden: false,
        description: " Review the project ",
        model: { providerID: "anthropic", modelID: "claude-opus" },
      } as Agent,
      {
        name: "hidden-agent",
        mode: "primary",
        hidden: true,
      } as Agent,
      {
        name: "subagent-only",
        mode: "subagent",
        hidden: false,
      } as Agent,
    ]);
    const commands = flattenOpenCodeCommands([
      { name: " review ", description: " Review code " } as OpenCodeCommandInput,
      { name: "build", description: "   " } as OpenCodeCommandInput,
      { name: "   " } as OpenCodeCommandInput,
    ]);

    expect(agents).toEqual([
      {
        name: "project-review",
        displayName: "Project Review",
        description: " Review the project ",
        model: "anthropic/claude-opus",
      },
    ]);
    expect(commands).toEqual([{ name: "build" }, { name: "review", description: "Review code" }]);
  });

  it("classifies only command-discovery compatibility failures as unsupported", () => {
    const error = (detail: string) =>
      new OpenCodeRuntimeError({ operation: "command.list", detail });

    expect(isUnsupportedOpenCodeCommandListError(error("status=404 body={}"))).toBe(true);
    expect(isUnsupportedOpenCodeCommandListError(error("unknown method command.list"))).toBe(true);
    expect(isUnsupportedOpenCodeCommandListError(error("connection refused"))).toBe(false);
  });

  it("preserves generic provider title-casing when merged CLI models are absent from inventory", () => {
    const models = mergeOpenCodeCliModelDescriptors({
      inventory: {
        providerList: { connected: [], all: [] },
        consoleState: null,
      },
      models: [],
      cliModels: [
        {
          slug: "xai/grok-code-fast",
          providerID: "xai",
          modelID: "grok-code-fast",
          name: "Grok Code Fast",
          variants: [],
          supportedReasoningEfforts: [],
        },
      ],
    });

    expect(models).toEqual([
      {
        slug: "xai/grok-code-fast",
        name: "Grok Code Fast",
        upstreamProviderId: "xai",
        upstreamProviderName: "Xai",
      },
    ]);
  });
});
