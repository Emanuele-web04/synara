// Live contract check for isolated Codex text generation against a real `codex` binary.
// Skipped unless SYNARA_LIVE_CODEX_TEXT_GENERATION=1 is set; CI never runs it. Run locally
// after a Codex CLI update:
//   SYNARA_LIVE_CODEX_TEXT_GENERATION=1 bunx vitest run src/git/Layers/CodexTextGeneration.live.test.ts
// Uses `codex` on PATH, or CODEX_LIVE_BINARY. No model request leaves the machine: the CLI
// talks to a local Responses endpoint with a placeholder API key, and every other host is
// sent to a local proxy that refuses it.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";
import { CodexTextGenerationLive } from "./CodexTextGeneration.ts";

const LIVE = process.env.SYNARA_LIVE_CODEX_TEXT_GENERATION === "1";
const BINARY = process.env.CODEX_LIVE_BINARY ?? "codex";
const GENERATED_TITLE = "Live contract title";

type CapturedRequest = {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
};

type MockCodexBackend = {
  readonly server: Server;
  readonly port: number;
  readonly requests: CapturedRequest[];
  readonly refusedHosts: string[];
};

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function parseBody(text: string): unknown {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function sseEvent(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function completedResponseStream(): string {
  return [
    sseEvent("response.created", { response: { id: "resp_live_contract" } }),
    sseEvent("response.output_item.done", {
      item: {
        type: "message",
        role: "assistant",
        id: "msg_live_contract",
        content: [{ type: "output_text", text: JSON.stringify({ title: GENERATED_TITLE }) }],
      },
    }),
    sseEvent("response.completed", {
      response: {
        id: "resp_live_contract",
        usage: {
          input_tokens: 1,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 2,
        },
      },
    }),
  ].join("");
}

function startMockCodexBackend(): Promise<MockCodexBackend> {
  const requests: CapturedRequest[] = [];
  const refusedHosts: string[] = [];
  const server = createServer(async (request, response) => {
    const url = request.url ?? "";
    if (/^[a-z]+:\/\//iu.test(url)) {
      // Plain-HTTP proxy request for another host.
      refusedHosts.push(new URL(url).host);
      response.writeHead(403).end();
      return;
    }
    const body = parseBody(await readBody(request));
    requests.push({ method: request.method ?? "", url, body });
    if (request.method === "POST" && url.split("?")[0]?.endsWith("/responses")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(completedResponseStream());
      return;
    }
    response.writeHead(404, { "content-type": "application/json" }).end("{}");
  });
  // HTTPS proxy tunnel for another host: record and refuse it.
  server.on("connect", (request, socket) => {
    refusedHosts.push(request.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, port, requests, refusedHosts });
    });
  });
}

const API_KEY_ENV_NAME = "CODEX_LIVE_CONTRACT_API_KEY";

// An API-key provider keeps the run local: since 0.177 the ChatGPT sign-in path
// requires an HTTPS backend for workspace routing. Apps, connectors and plugins,
// which need ChatGPT sign-in, stay switched off by the same overrides either way.
function writeSourceCodexHome(directory: string, port: number) {
  writeFileSync(
    nodePath.join(directory, "config.toml"),
    [
      'model_provider = "live_contract"',
      "",
      "[model_providers.live_contract]",
      'name = "Live contract"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      `env_key = "${API_KEY_ENV_NAME}"`,
      'wire_api = "responses"',
      "",
    ].join("\n"),
  );
}

const textGenerationLayer = CodexTextGenerationLive.pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "synara-codex-text-generation-live-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

describe.skipIf(!LIVE)("Codex text generation live contract", () => {
  let backend: MockCodexBackend;
  let workspace: string;

  beforeEach(async () => {
    backend = await startMockCodexBackend();
    workspace = mkdtempSync(nodePath.join(tmpdir(), "synara-codex-live-"));
    const proxy = `http://127.0.0.1:${backend.port}`;
    for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy"]) {
      vi.stubEnv(name, proxy);
    }
    vi.stubEnv("NO_PROXY", "127.0.0.1,localhost");
    vi.stubEnv("no_proxy", "127.0.0.1,localhost");
    vi.stubEnv("SYNARA_HOME", nodePath.join(workspace, "synara-home"));
    vi.stubEnv(API_KEY_ENV_NAME, "live-contract-placeholder-key");
  });

  afterEach(async () => {
    const capturePath = process.env.CODEX_LIVE_CAPTURE_PATH;
    if (capturePath) {
      // Debugging aid: what the CLI asked the local backend for, and which hosts it tried.
      writeFileSync(
        capturePath,
        JSON.stringify({ requests: backend.requests, refusedHosts: backend.refusedHosts }, null, 2),
      );
    }
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => backend.server.close(() => resolve()));
    rmSync(workspace, { recursive: true, force: true });
  });

  it("accepts every override and sends the model no tools", async () => {
    const sourceHome = nodePath.join(workspace, "codex-home");
    const projectDirectory = nodePath.join(workspace, "project");
    mkdirSync(sourceHome);
    mkdirSync(projectDirectory);
    writeSourceCodexHome(sourceHome, backend.port);

    const generated = await Effect.runPromise(
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration.generateThreadTitle({
          cwd: projectDirectory,
          message: "Why did the automatic chat rename stop working after the update?",
          providerOptions: { codex: { homePath: sourceHome, binaryPath: BINARY } },
        });
      }).pipe(Effect.provide(textGenerationLayer)),
    );

    expect(generated.title).toBe(GENERATED_TITLE);
    const modelRequests = backend.requests.filter((request) =>
      request.url.split("?")[0]?.endsWith("/responses"),
    );
    expect(modelRequests.length).toBeGreaterThan(0);
    for (const request of modelRequests) {
      const tools = (request.body as { tools?: unknown } | undefined)?.tools;
      expect(tools ?? []).toEqual([]);
    }
    // Codex's own feature-flag fetch (ab.chatgpt.com) still goes to the refusing proxy;
    // it is not a model tool, so it is captured above but not asserted here.
  });
});
