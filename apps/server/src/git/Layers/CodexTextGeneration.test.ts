import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem, Layer, Path } from "effect";
import { expect, vi } from "vitest";

import {
  resolveCodexHomeOverlayAccountSegment,
  resolveSynaraCodexHomeOverlayPath,
} from "../../codexHomePaths.ts";
import { ServerConfig } from "../../config.ts";
import {
  CodexTextGenerationLive,
  codexTextGenerationPlatformError,
  makeCodexTextGenerationLive,
} from "./CodexTextGeneration.ts";
import { TextGenerationError } from "../Errors.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";

const CodexTextGenerationTestLayer = CodexTextGenerationLive.pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-codex-text-generation-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const CodexTextGenerationTimeoutTestLayer = makeCodexTextGenerationLive({
  requestTimeoutMs: 500,
  killGraceMs: 100,
  outputDrainMs: 50,
  finalOutputDrainMs: 100,
}).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-codex-text-generation-process-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const CodexTextGenerationAuthDeadlineTestLayer = makeCodexTextGenerationLive({
  requestTimeoutMs: 500,
  killGraceMs: 600,
  outputDrainMs: 50,
  finalOutputDrainMs: 100,
}).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-codex-text-generation-auth-deadline-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const CodexTextGenerationDrainTestLayer = makeCodexTextGenerationLive({
  requestTimeoutMs: 5_000,
  killGraceMs: 100,
  outputDrainMs: 50,
  finalOutputDrainMs: 100,
}).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-codex-text-generation-drain-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

let codexEnvQueue = Promise.resolve();

const realTestClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => Date.now(),
  currentTimeMillis: Effect.sync(() => Date.now()),
  currentTimeNanosUnsafe: () => process.hrtime.bigint(),
  currentTimeNanos: Effect.sync(() => process.hrtime.bigint()),
  sleep: (duration) =>
    Effect.callback<void>((resume) => {
      const timer = setTimeout(() => resume(Effect.void), Duration.toMillis(duration));
      return Effect.sync(() => clearTimeout(timer));
    }),
};

function acquireCodexEnvLock() {
  return Effect.promise(async () => {
    let releaseLock = () => {};
    const previous = codexEnvQueue;
    codexEnvQueue = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await previous;
    return releaseLock;
  });
}

function waitForFile(path: string, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (existsSync(path)) {
        resolve();
      } else if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error(`Timed out waiting for test marker: ${path}`));
      } else {
        setTimeout(poll, 10);
      }
    };
    poll();
  });
}

function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      try {
        process.kill(pid, 0);
      } catch {
        resolve();
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error(`Timed out waiting for process ${pid} to exit.`));
      } else {
        setTimeout(poll, 10);
      }
    };
    poll();
  });
}

function futureChatgptAccessToken(subject: string, validitySeconds = 3_600): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({
    exp: Math.floor(Date.now() / 1_000) + validitySeconds,
    sub: subject,
  })}.signature`;
}

function futureChatgptIdToken(planType = "plus"): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({
    exp: Math.floor(Date.now() / 1_000) + 3_600,
    "https://api.openai.com/auth": { chatgpt_plan_type: planType },
  })}.signature`;
}

type FakeCodexOptions = {
  output: string;
  codexVersionOutput?: string;
  codexVersionExitCode?: number;
  exitCode?: number;
  stderr?: string;
  requireImage?: boolean;
  forbidImage?: boolean;
  stdinMustContain?: string;
  stdinMustNotContain?: string;
  requireCodexHome?: boolean;
  requireAuthJson?: boolean;
  forbidAuthJson?: boolean;
  requireSkipGitRepoCheck?: boolean;
  requireApprovalNever?: boolean;
  forbidIgnoreUserConfig?: boolean;
  requireAzureProviderRouting?: boolean;
  requireNoUserExtensions?: boolean;
  requireSecureIsolation?: boolean;
  forbiddenCwd?: string;
  trapTerm?: boolean;
  exitOnTerm?: boolean;
  termMarkerPath?: string;
  pidMarkerPath?: string;
  readyMarkerPath?: string;
  resourceManifestPath?: string;
  permissiveUmask?: boolean;
  rotatedAuth?: string;
  codexHomeConfigMustContain?: string;
  codexHomeConfigMustNotContain?: string;
  requireToolIsolation?: boolean;
  expectedChildEnv?: Record<string, string>;
  forbiddenChildEnvKeys?: ReadonlyArray<string>;
  holdPipesAfterRootExit?: boolean;
  closePipesAfterRootExit?: boolean;
  /** Mimic Codex 0.177+: refuse any `--config` key outside this list, naming it the same way. */
  strictConfigKeys?: ReadonlyArray<string>;
  /** Appends one line per `codex exec` launch. */
  launchLogPath?: string;
  /**
   * How the fake reads `[agents]` in `--config` and config.toml. `roles`
   * mimics Codex before 0.145, which maps every entry to a role table and
   * refuses to load anything else; `settings` mimics 0.177 and requires
   * `agents.enabled = false` in both channels to turn off subagent tools.
   */
  agentsConfig?: "roles" | "settings";
};

// Collects every `agents.<name>` entry from both config channels, the way
// Codex merges them, then applies the selected `[agents]` schema.
const FAKE_CODEX_AGENTS_CONFIG_CHECK = String.raw`
const fs = require("node:fs");
const [schema, overrides, configPath] = process.argv.slice(2);
const entries = [];
for (const override of overrides.split("\n")) {
  const match = /^agents\.([^.=]+)=(.*)$/.exec(override);
  if (match) entries.push({ source: "-c/--config", name: match[1], value: match[2].trim() });
}
let table = "";
for (const line of fs.readFileSync(configPath, "utf8").split("\n")) {
  const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
  if (header) {
    table = header[1].trim();
    continue;
  }
  const assignment = /^\s*([\w.-]+)\s*=\s*(.*)$/.exec(line);
  if (!assignment) continue;
  const match = /^agents\.([^.]+)$/.exec(table ? table + "." + assignment[1] : assignment[1]);
  if (match) entries.push({ source: "config.toml", name: match[1], value: assignment[2].trim() });
}
if (schema === "roles") {
  const invalid = entries.find((entry) => !entry.value.startsWith("{"));
  if (invalid) {
    process.stderr.write(
      "Error loading config.toml: " + invalid.source + ": invalid type: " + invalid.value +
        ", expected struct AgentRoleToml\n",
    );
    process.exit(1);
  }
} else {
  for (const source of ["-c/--config", "config.toml"]) {
    const disabled = entries.some(
      (entry) => entry.source === source && entry.name === "enabled" && entry.value === "false",
    );
    if (!disabled) {
      process.stderr.write("missing agents.enabled=false in " + source + "\n");
      process.exit(1);
    }
  }
}
`;

function shellLiteral(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function makeFakeCodexBinary(dir: string, input: FakeCodexOptions) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const binDir = path.join(dir, "bin");
    const codexPath = path.join(binDir, "codex");
    const agentsConfigCheckPath = path.join(binDir, "agents-config-check.cjs");
    yield* fs.makeDirectory(binDir, { recursive: true });
    if (input.agentsConfig !== undefined) {
      yield* fs.writeFileString(agentsConfigCheckPath, FAKE_CODEX_AGENTS_CONFIG_CHECK);
    }

    const embeddedEnvironment = {
      SYNARA_FAKE_CODEX_VERSION_OUTPUT: input.codexVersionOutput ?? "codex-cli 0.105.0",
      SYNARA_FAKE_CODEX_VERSION_EXIT_CODE: String(input.codexVersionExitCode ?? 0),
      SYNARA_FAKE_CODEX_OUTPUT_B64: Buffer.from(input.output, "utf8").toString("base64"),
      SYNARA_FAKE_CODEX_EXIT_CODE: String(input.exitCode ?? 0),
      SYNARA_FAKE_CODEX_STDERR: input.stderr ?? "",
      SYNARA_FAKE_CODEX_REQUIRE_IMAGE: input.requireImage ? "1" : "",
      SYNARA_FAKE_CODEX_FORBID_IMAGE: input.forbidImage ? "1" : "",
      SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN: input.stdinMustContain ?? "",
      SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN: input.stdinMustNotContain ?? "",
      SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME: input.requireCodexHome ? "1" : "",
      SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON: input.requireAuthJson ? "1" : "",
      SYNARA_FAKE_CODEX_FORBID_AUTH_JSON: input.forbidAuthJson ? "1" : "",
      SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK: input.requireSkipGitRepoCheck ? "1" : "",
      SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER: input.requireApprovalNever ? "1" : "",
      SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG: input.forbidIgnoreUserConfig ? "1" : "",
      SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING: input.requireAzureProviderRouting
        ? "1"
        : "",
      SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS: input.requireNoUserExtensions ? "1" : "",
      SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION: input.requireSecureIsolation ? "1" : "",
      SYNARA_FAKE_CODEX_FORBIDDEN_CWD: input.forbiddenCwd ?? "",
      SYNARA_FAKE_CODEX_TRAP_TERM: input.trapTerm ? "1" : "",
      SYNARA_FAKE_CODEX_EXIT_ON_TERM: input.exitOnTerm ? "1" : "",
      SYNARA_FAKE_CODEX_TERM_MARKER: input.termMarkerPath ?? "",
      SYNARA_FAKE_CODEX_PID_MARKER: input.pidMarkerPath ?? "",
      SYNARA_FAKE_CODEX_READY_MARKER: input.readyMarkerPath ?? "",
      SYNARA_FAKE_CODEX_RESOURCE_MANIFEST: input.resourceManifestPath ?? "",
      SYNARA_FAKE_CODEX_ROTATED_AUTH: input.rotatedAuth ?? "",
      SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN: input.codexHomeConfigMustContain ?? "",
      SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN:
        input.codexHomeConfigMustNotContain ?? "",
      SYNARA_FAKE_CODEX_REQUIRE_TOOL_ISOLATION: input.requireToolIsolation ? "1" : "",
      SYNARA_FAKE_CODEX_EXPECTED_ENV_B64: Buffer.from(
        JSON.stringify(input.expectedChildEnv ?? {}),
      ).toString("base64"),
      SYNARA_FAKE_CODEX_FORBIDDEN_ENV_B64: Buffer.from(
        JSON.stringify(input.forbiddenChildEnvKeys ?? []),
      ).toString("base64"),
      SYNARA_FAKE_CODEX_HOLD_PIPES_AFTER_ROOT_EXIT: input.holdPipesAfterRootExit ? "1" : "",
      SYNARA_FAKE_CODEX_CLOSE_PIPES_AFTER_ROOT_EXIT: input.closePipesAfterRootExit ? "1" : "",
      SYNARA_FAKE_CODEX_STRICT_CONFIG_KEYS_B64: input.strictConfigKeys
        ? Buffer.from(JSON.stringify(input.strictConfigKeys)).toString("base64")
        : "",
      SYNARA_FAKE_CODEX_LAUNCH_LOG: input.launchLogPath ?? "",
      SYNARA_FAKE_CODEX_AGENTS_CONFIG: input.agentsConfig ?? "",
      SYNARA_FAKE_CODEX_AGENTS_CONFIG_CHECK: agentsConfigCheckPath,
    };

    yield* fs.writeFileString(
      codexPath,
      [
        "#!/bin/sh",
        ...Object.entries(embeddedEnvironment).map(
          ([key, value]) => `${key}=${shellLiteral(value)}`,
        ),
        'if [ "$1" = "--version" ]; then',
        '  printf "%s\n" "$SYNARA_FAKE_CODEX_VERSION_OUTPUT"',
        '  exit "$SYNARA_FAKE_CODEX_VERSION_EXIT_CODE"',
        "fi",
        'output_path=""',
        'schema_path=""',
        'config_overrides=""',
        "while [ $# -gt 0 ]; do",
        '  if [ "$1" = "--image" ]; then',
        "    shift",
        '    if [ -n "$1" ]; then',
        '      seen_image="1"',
        "    fi",
        "    continue",
        "  fi",
        '  if [ "$1" = "--skip-git-repo-check" ]; then',
        '    seen_skip_git_repo_check="1"',
        "  fi",
        '  if [ "$1" = "--ignore-user-config" ]; then',
        '    seen_ignore_user_config="1"',
        "  fi",
        '  if [ "$1" = "--config" ]; then',
        "    shift",
        '    config_overrides="${config_overrides}${config_overrides:+\n}$1"',
        '    if [ "$1" = "approval_policy=\\"never\\"" ]; then',
        '      seen_approval_never="1"',
        "    fi",
        "    continue",
        "  fi",
        '  if [ "$1" = "--output-last-message" ]; then',
        "    shift",
        '    output_path="$1"',
        "  fi",
        '  if [ "$1" = "--output-schema" ]; then',
        "    shift",
        '    schema_path="$1"',
        "  fi",
        "  shift",
        "done",
        'if [ -n "$SYNARA_FAKE_CODEX_LAUNCH_LOG" ]; then',
        '  printf "%s\\n" "exec" >> "$SYNARA_FAKE_CODEX_LAUNCH_LOG"',
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_STRICT_CONFIG_KEYS_B64" ]; then',
        '  node -e \'const accepted=new Set(JSON.parse(Buffer.from(process.argv[1],"base64"))); for (const override of process.argv[2].split("\\n")) { if (!override) continue; const key=override.split("=")[0]; if (!accepted.has(key)) { process.stderr.write("Error: unknown configuration field `"+key+"` for -c/--config. Use a dedicated flag or set the key in config.toml.\\n"); process.exit(1); } }\' "$SYNARA_FAKE_CODEX_STRICT_CONFIG_KEYS_B64" "$config_overrides" || exit 1',
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_AGENTS_CONFIG" ]; then',
        '  node "$SYNARA_FAKE_CODEX_AGENTS_CONFIG_CHECK" "$SYNARA_FAKE_CODEX_AGENTS_CONFIG" "$config_overrides" "$CODEX_HOME/config.toml" || exit 1',
        "fi",
        'stdin_content="$(cat)"',
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_IMAGE" = "1" ] && [ "$seen_image" != "1" ]; then',
        '  printf "%s\\n" "missing --image input" >&2',
        "  exit 2",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_FORBID_IMAGE" = "1" ] && [ "$seen_image" = "1" ]; then',
        '  printf "%s\n" "unexpected --image input" >&2',
        "  exit 23",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK" = "1" ] && [ "$seen_skip_git_repo_check" != "1" ]; then',
        '  printf "%s\\n" "missing --skip-git-repo-check" >&2',
        "  exit 9",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER" = "1" ] && [ "$seen_approval_never" != "1" ]; then',
        '  printf "%s\\n" "missing approval_policy=never" >&2',
        "  exit 10",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG" = "1" ] && [ "$seen_ignore_user_config" = "1" ]; then',
        '  printf "%s\\n" "error: unexpected argument --ignore-user-config" >&2',
        "  exit 12",
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN" ]; then',
        '  printf "%s" "$stdin_content" | grep -F -- "$SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN" >/dev/null || {',
        '    printf "%s\\n" "stdin missing expected content" >&2',
        "    exit 3",
        "  }",
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN" ]; then',
        '  if printf "%s" "$stdin_content" | grep -F -- "$SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN" >/dev/null; then',
        '    printf "%s\\n" "stdin contained forbidden content" >&2',
        "    exit 4",
        "  fi",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME" = "1" ] && [ -z "$CODEX_HOME" ]; then',
        '  printf "%s\\n" "missing CODEX_HOME" >&2',
        "  exit 5",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON" = "1" ] && [ ! -f "$CODEX_HOME/auth.json" ]; then',
        '  printf "%s\\n" "missing auth.json in CODEX_HOME" >&2',
        "  exit 6",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_FORBID_AUTH_JSON" = "1" ] && [ -f "$CODEX_HOME/auth.json" ]; then',
        '  printf "%s\\n" "unexpected auth.json in CODEX_HOME" >&2',
        "  exit 11",
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN" ]; then',
        '  grep -F -- "$SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN" "$CODEX_HOME/config.toml" >/dev/null || {',
        '    printf "%s\\n" "CODEX_HOME config missing expected content" >&2',
        "    exit 7",
        "  }",
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN" ]; then',
        '  if grep -F -- "$SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN" "$CODEX_HOME/config.toml" >/dev/null; then',
        '    printf "%s\\n" "CODEX_HOME config contained forbidden content" >&2',
        "    exit 8",
        "  fi",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING" = "1" ]; then',
        '  grep -F -- "model_provider = \\"azure\\"" "$CODEX_HOME/config.toml" >/dev/null || exit 13',
        '  grep -F -- "[model_providers.azure]" "$CODEX_HOME/config.toml" >/dev/null || exit 14',
        '  grep -F -- "env_key = \\"AZURE_OPENAI_API_KEY\\"" "$CODEX_HOME/config.toml" >/dev/null || exit 15',
        '  grep -F -- "base_url = \\"https://example.openai.azure.com/openai\\"" "$CODEX_HOME/config.toml" >/dev/null || exit 19',
        '  [ "$AZURE_OPENAI_API_KEY" = "test-key" ] || exit 16',
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS" = "1" ]; then',
        '  if grep -F -- "[[skills.config]]" "$CODEX_HOME/config.toml" >/dev/null || grep -F -- "[plugins." "$CODEX_HOME/config.toml" >/dev/null; then',
        '    printf "%s\\n" "user extension config leaked into CODEX_HOME" >&2',
        "    exit 17",
        "  fi",
        '  if grep -E -- "^(notify|sqlite_home|instructions)[[:space:]]*=|^\\[(mcp_servers|projects|shell_environment_policy)" "$CODEX_HOME/config.toml" >/dev/null; then',
        '    printf "%s\\n" "executable or unrelated config leaked into CODEX_HOME" >&2',
        "    exit 22",
        "  fi",
        '  if [ -e "$CODEX_HOME/skills" ] || [ -e "$CODEX_HOME/plugins" ]; then',
        '    printf "%s\\n" "user extension assets leaked into CODEX_HOME" >&2',
        "    exit 18",
        "  fi",
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_TOOL_ISOLATION" = "1" ]; then',
        '  for required in "features.shell_tool=false" "features.unified_exec=false" "features.js_repl=false" "features.code_mode=false" "features.multi_agent=false" "features.apps=false" "features.connectors=false" "features.plugins=false" "features.tool_search=false" "web_search=\\\"disabled\\\"" "features.view_image=false" "features.goals=false" "tools.experimental_request_user_input.enabled=false" "features.artifact=false" "features.memory_tool=false"; do',
        '    printf "%s\n" "$config_overrides" | grep -F -x -- "$required" >/dev/null || { printf "%s\n" "missing tool override: $required" >&2; exit 24; }',
        "  done",
        '  node -e \'const fs=require("node:fs"); const text=fs.readFileSync(process.argv[1],"utf8"); const match=/^model_catalog_json\\s*=\\s*"([^"]+)"/m.exec(text); if(!match) process.exit(1); const model=JSON.parse(fs.readFileSync(match[1],"utf8")).models[0]; if(model.apply_patch_tool_type!==null||model.experimental_supported_tools.length!==0||JSON.stringify(model.input_modalities)!=="[\\\"text\\\"]") process.exit(2);\' "$CODEX_HOME/config.toml" || {',
        '    printf "%s\n" "invalid text-only model catalog" >&2',
        "    exit 25",
        "  }",
        "fi",
        'node -e \'const expected=JSON.parse(Buffer.from(process.argv[1],"base64")); const forbidden=JSON.parse(Buffer.from(process.argv[2],"base64")); for(const [key,value] of Object.entries(expected)) if(process.env[key]!==value) process.exit(1); for(const key of forbidden) if(Object.hasOwn(process.env,key)) process.exit(2);\' "$SYNARA_FAKE_CODEX_EXPECTED_ENV_B64" "$SYNARA_FAKE_CODEX_FORBIDDEN_ENV_B64" || {',
        '  printf "%s\n" "child environment isolation failed" >&2',
        "  exit 26",
        "}",
        'if [ "$SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION" = "1" ]; then',
        '  if [ "$CODEX_SQLITE_HOME" != "$CODEX_HOME" ]; then',
        '    printf "%s\\n" "CODEX_SQLITE_HOME is not isolated with CODEX_HOME" >&2',
        "    exit 20",
        "  fi",
        '  node -e \'const fs=require("node:fs"); const [home,cwd,config,schema,output,forbidden]=process.argv.slice(1); const mode=(p)=>fs.statSync(p).mode & 0o777; if (home===forbidden || cwd===forbidden || fs.readdirSync(cwd).length!==0 || mode(home)!==0o700 || mode(cwd)!==0o700 || mode(config)!==0o600 || mode(schema)!==0o600 || mode(output)!==0o600) process.exit(1);\' "$CODEX_HOME" "$PWD" "$CODEX_HOME/config.toml" "$schema_path" "$output_path" "$SYNARA_FAKE_CODEX_FORBIDDEN_CWD" || {',
        '    printf "%s\\n" "Codex process resources were not privately isolated" >&2',
        "    exit 21",
        "  }",
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_RESOURCE_MANIFEST" ]; then',
        '  node -e \'const fs=require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));\' "$SYNARA_FAKE_CODEX_RESOURCE_MANIFEST" "$CODEX_HOME" "$PWD" "$schema_path" "$output_path"',
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_TRAP_TERM" = "1" ]; then',
        '  exec node -e \'const fs=require("node:fs"); const [term,pid,ready,diagnostic,exitOnTerm]=process.argv.slice(1); fs.writeFileSync(pid,String(process.pid)); process.on("SIGTERM",()=>{fs.appendFileSync(term,"TERM\\n");if(exitOnTerm==="1")setTimeout(()=>process.exit(0),50)}); fs.writeFileSync(ready,"ready"); if(diagnostic){process.stderr.write(diagnostic.slice(0,12)); setTimeout(()=>process.stderr.write(diagnostic.slice(12)+"\\n"),20)} setInterval(()=>{},1000);\' "$SYNARA_FAKE_CODEX_TERM_MARKER" "$SYNARA_FAKE_CODEX_PID_MARKER" "$SYNARA_FAKE_CODEX_READY_MARKER" "$SYNARA_FAKE_CODEX_STDERR" "$SYNARA_FAKE_CODEX_EXIT_ON_TERM"',
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_STDERR" ]; then',
        '  printf "%s\\n" "$SYNARA_FAKE_CODEX_STDERR" >&2',
        "fi",
        'if [ -n "$SYNARA_FAKE_CODEX_ROTATED_AUTH" ]; then',
        '  printf "%s" "$SYNARA_FAKE_CODEX_ROTATED_AUTH" > "$CODEX_HOME/auth.json"',
        "fi",
        'if [ -n "$output_path" ]; then',
        '  node -e \'const fs=require("node:fs"); const value=process.argv[2] ?? ""; fs.writeFileSync(process.argv[1], Buffer.from(value, "base64"));\' "$output_path" "${SYNARA_FAKE_CODEX_OUTPUT_B64:-e30=}"',
        "fi",
        // Keep descendants alive through SIGTERM to exercise process-group escalation.
        'if [ "$SYNARA_FAKE_CODEX_HOLD_PIPES_AFTER_ROOT_EXIT" = "1" ]; then',
        '  node -e \'const fs=require("node:fs"),{spawn}=require("node:child_process"); const [pid,ready]=process.argv.slice(1); const source=`const fs=require("node:fs"); const [ready]=process.argv.slice(1); process.on("SIGHUP",()=>{}); process.on("SIGTERM",()=>{}); fs.writeFileSync(ready,"ready"); setInterval(()=>{},1000);`; const child=spawn(process.execPath,["-e",source,ready],{stdio:["ignore",1,2]}); fs.writeFileSync(pid,String(child.pid)); const wait=new Int32Array(new SharedArrayBuffer(4)); const deadline=Date.now()+2000; while(!fs.existsSync(ready)&&Date.now()<deadline) Atomics.wait(wait,0,0,10); if(!fs.existsSync(ready)){child.kill("SIGKILL");process.exit(3)} child.unref();\' "$SYNARA_FAKE_CODEX_PID_MARKER" "$SYNARA_FAKE_CODEX_READY_MARKER" || exit 27',
        "fi",
        'if [ "$SYNARA_FAKE_CODEX_CLOSE_PIPES_AFTER_ROOT_EXIT" = "1" ]; then',
        '  node -e \'const fs=require("node:fs"),{spawn}=require("node:child_process"); const [pid,ready]=process.argv.slice(1); const source=`const fs=require("node:fs"); const [ready]=process.argv.slice(1); process.on("SIGHUP",()=>{}); process.on("SIGTERM",()=>{}); fs.writeFileSync(ready,"ready"); setInterval(()=>{},1000);`; const child=spawn(process.execPath,["-e",source,ready],{stdio:"ignore"}); fs.writeFileSync(pid,String(child.pid)); const wait=new Int32Array(new SharedArrayBuffer(4)); const deadline=Date.now()+2000; while(!fs.existsSync(ready)&&Date.now()<deadline) Atomics.wait(wait,0,0,10); if(!fs.existsSync(ready)){child.kill("SIGKILL");process.exit(3)} child.unref();\' "$SYNARA_FAKE_CODEX_PID_MARKER" "$SYNARA_FAKE_CODEX_READY_MARKER" || exit 28',
        "fi",
        'exit "${SYNARA_FAKE_CODEX_EXIT_CODE:-0}"',
        "",
      ].join("\n"),
    );
    yield* fs.chmod(codexPath, 0o755);
    return binDir;
  });
}

function withFakeCodexEnv<A, E, R>(input: FakeCodexOptions, effect: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.gen(function* () {
      const releaseLock = yield* acquireCodexEnvLock();
      const fs = yield* FileSystem.FileSystem;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "synara-codex-text-" });
      const binDir = yield* makeFakeCodexBinary(tempDir, input);
      const previousPath = process.env.PATH;
      const previousSynaraHome = process.env.SYNARA_HOME;
      const previousOutput = process.env.SYNARA_FAKE_CODEX_OUTPUT_B64;
      const previousExitCode = process.env.SYNARA_FAKE_CODEX_EXIT_CODE;
      const previousStderr = process.env.SYNARA_FAKE_CODEX_STDERR;
      const previousRequireImage = process.env.SYNARA_FAKE_CODEX_REQUIRE_IMAGE;
      const previousStdinMustContain = process.env.SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN;
      const previousStdinMustNotContain = process.env.SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN;
      const previousRequireCodexHome = process.env.SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME;
      const previousRequireAuthJson = process.env.SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON;
      const previousForbidAuthJson = process.env.SYNARA_FAKE_CODEX_FORBID_AUTH_JSON;
      const previousRequireSkipGitRepoCheck =
        process.env.SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK;
      const previousRequireApprovalNever = process.env.SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER;
      const previousForbidIgnoreUserConfig =
        process.env.SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG;
      const previousRequireAzureProviderRouting =
        process.env.SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING;
      const previousRequireNoUserExtensions =
        process.env.SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS;
      const previousRotatedAuth = process.env.SYNARA_FAKE_CODEX_ROTATED_AUTH;
      const previousRequireSecureIsolation = process.env.SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION;
      const previousForbiddenCwd = process.env.SYNARA_FAKE_CODEX_FORBIDDEN_CWD;
      const previousTrapTerm = process.env.SYNARA_FAKE_CODEX_TRAP_TERM;
      const previousTermMarker = process.env.SYNARA_FAKE_CODEX_TERM_MARKER;
      const previousPidMarker = process.env.SYNARA_FAKE_CODEX_PID_MARKER;
      const previousReadyMarker = process.env.SYNARA_FAKE_CODEX_READY_MARKER;
      const previousResourceManifest = process.env.SYNARA_FAKE_CODEX_RESOURCE_MANIFEST;
      const previousUmask = process.umask();
      const previousCodexHomeConfigMustContain =
        process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN;
      const previousCodexHomeConfigMustNotContain =
        process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN;

      yield* Effect.sync(() => {
        process.env.PATH = `${binDir}:${previousPath ?? ""}`;
        process.env.SYNARA_HOME = tempDir;
        if (input.permissiveUmask) process.umask(0);
        process.env.SYNARA_FAKE_CODEX_OUTPUT_B64 = Buffer.from(input.output, "utf8").toString(
          "base64",
        );

        if (input.exitCode !== undefined) {
          process.env.SYNARA_FAKE_CODEX_EXIT_CODE = String(input.exitCode);
        } else {
          delete process.env.SYNARA_FAKE_CODEX_EXIT_CODE;
        }

        if (input.stderr !== undefined) {
          process.env.SYNARA_FAKE_CODEX_STDERR = input.stderr;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_STDERR;
        }

        if (input.requireImage) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_IMAGE = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_IMAGE;
        }

        if (input.stdinMustContain !== undefined) {
          process.env.SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN = input.stdinMustContain;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN;
        }

        if (input.stdinMustNotContain !== undefined) {
          process.env.SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN = input.stdinMustNotContain;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN;
        }

        if (input.requireCodexHome) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME;
        }

        if (input.requireAuthJson) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON;
        }

        if (input.forbidAuthJson) {
          process.env.SYNARA_FAKE_CODEX_FORBID_AUTH_JSON = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_FORBID_AUTH_JSON;
        }

        if (input.requireSkipGitRepoCheck) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK;
        }

        if (input.requireApprovalNever) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER;
        }

        if (input.forbidIgnoreUserConfig) {
          process.env.SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG;
        }

        if (input.requireAzureProviderRouting) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING;
        }

        if (input.requireNoUserExtensions) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS;
        }

        if (input.requireSecureIsolation) {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION;
        }

        if (input.forbiddenCwd !== undefined) {
          process.env.SYNARA_FAKE_CODEX_FORBIDDEN_CWD = input.forbiddenCwd;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_FORBIDDEN_CWD;
        }

        if (input.trapTerm) {
          process.env.SYNARA_FAKE_CODEX_TRAP_TERM = "1";
        } else {
          delete process.env.SYNARA_FAKE_CODEX_TRAP_TERM;
        }
        for (const [key, value] of [
          ["SYNARA_FAKE_CODEX_TERM_MARKER", input.termMarkerPath],
          ["SYNARA_FAKE_CODEX_PID_MARKER", input.pidMarkerPath],
          ["SYNARA_FAKE_CODEX_READY_MARKER", input.readyMarkerPath],
          ["SYNARA_FAKE_CODEX_RESOURCE_MANIFEST", input.resourceManifestPath],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }

        if (input.rotatedAuth !== undefined) {
          process.env.SYNARA_FAKE_CODEX_ROTATED_AUTH = input.rotatedAuth;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_ROTATED_AUTH;
        }

        if (input.codexHomeConfigMustContain !== undefined) {
          process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN =
            input.codexHomeConfigMustContain;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN;
        }

        if (input.codexHomeConfigMustNotContain !== undefined) {
          process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN =
            input.codexHomeConfigMustNotContain;
        } else {
          delete process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN;
        }
      });

      return {
        previousPath,
        previousSynaraHome,
        previousOutput,
        previousExitCode,
        previousStderr,
        previousRequireImage,
        previousStdinMustContain,
        previousStdinMustNotContain,
        previousRequireCodexHome,
        previousRequireAuthJson,
        previousForbidAuthJson,
        previousRequireSkipGitRepoCheck,
        previousRequireApprovalNever,
        previousForbidIgnoreUserConfig,
        previousRequireAzureProviderRouting,
        previousRequireNoUserExtensions,
        previousRotatedAuth,
        previousRequireSecureIsolation,
        previousForbiddenCwd,
        previousTrapTerm,
        previousTermMarker,
        previousPidMarker,
        previousReadyMarker,
        previousResourceManifest,
        previousUmask,
        previousCodexHomeConfigMustContain,
        previousCodexHomeConfigMustNotContain,
        releaseLock,
      };
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        process.env.PATH = previous.previousPath;
        if (previous.previousSynaraHome === undefined) {
          delete process.env.SYNARA_HOME;
        } else {
          process.env.SYNARA_HOME = previous.previousSynaraHome;
        }

        if (previous.previousOutput === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_OUTPUT_B64;
        } else {
          process.env.SYNARA_FAKE_CODEX_OUTPUT_B64 = previous.previousOutput;
        }

        if (previous.previousExitCode === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_EXIT_CODE;
        } else {
          process.env.SYNARA_FAKE_CODEX_EXIT_CODE = previous.previousExitCode;
        }

        if (previous.previousStderr === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_STDERR;
        } else {
          process.env.SYNARA_FAKE_CODEX_STDERR = previous.previousStderr;
        }

        if (previous.previousRequireImage === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_IMAGE;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_IMAGE = previous.previousRequireImage;
        }

        if (previous.previousStdinMustContain === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN;
        } else {
          process.env.SYNARA_FAKE_CODEX_STDIN_MUST_CONTAIN = previous.previousStdinMustContain;
        }

        if (previous.previousStdinMustNotContain === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN;
        } else {
          process.env.SYNARA_FAKE_CODEX_STDIN_MUST_NOT_CONTAIN =
            previous.previousStdinMustNotContain;
        }

        if (previous.previousRequireCodexHome === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_CODEX_HOME = previous.previousRequireCodexHome;
        }

        if (previous.previousRequireAuthJson === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_AUTH_JSON = previous.previousRequireAuthJson;
        }

        if (previous.previousForbidAuthJson === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_FORBID_AUTH_JSON;
        } else {
          process.env.SYNARA_FAKE_CODEX_FORBID_AUTH_JSON = previous.previousForbidAuthJson;
        }

        if (previous.previousRequireSkipGitRepoCheck === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_SKIP_GIT_REPO_CHECK =
            previous.previousRequireSkipGitRepoCheck;
        }

        if (previous.previousRequireApprovalNever === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_APPROVAL_NEVER =
            previous.previousRequireApprovalNever;
        }

        if (previous.previousForbidIgnoreUserConfig === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG;
        } else {
          process.env.SYNARA_FAKE_CODEX_FORBID_IGNORE_USER_CONFIG =
            previous.previousForbidIgnoreUserConfig;
        }

        if (previous.previousRequireAzureProviderRouting === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_AZURE_PROVIDER_ROUTING =
            previous.previousRequireAzureProviderRouting;
        }

        if (previous.previousRequireNoUserExtensions === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS;
        } else {
          process.env.SYNARA_FAKE_CODEX_REQUIRE_NO_USER_EXTENSIONS =
            previous.previousRequireNoUserExtensions;
        }

        if (previous.previousRotatedAuth === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_ROTATED_AUTH;
        } else {
          process.env.SYNARA_FAKE_CODEX_ROTATED_AUTH = previous.previousRotatedAuth;
        }

        if (previous.previousCodexHomeConfigMustContain === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN;
        } else {
          process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_CONTAIN =
            previous.previousCodexHomeConfigMustContain;
        }

        if (previous.previousCodexHomeConfigMustNotContain === undefined) {
          delete process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN;
        } else {
          process.env.SYNARA_FAKE_CODEX_CODEX_HOME_CONFIG_MUST_NOT_CONTAIN =
            previous.previousCodexHomeConfigMustNotContain;
        }

        for (const [key, value] of [
          ["SYNARA_FAKE_CODEX_REQUIRE_SECURE_ISOLATION", previous.previousRequireSecureIsolation],
          ["SYNARA_FAKE_CODEX_FORBIDDEN_CWD", previous.previousForbiddenCwd],
          ["SYNARA_FAKE_CODEX_TRAP_TERM", previous.previousTrapTerm],
          ["SYNARA_FAKE_CODEX_TERM_MARKER", previous.previousTermMarker],
          ["SYNARA_FAKE_CODEX_PID_MARKER", previous.previousPidMarker],
          ["SYNARA_FAKE_CODEX_READY_MARKER", previous.previousReadyMarker],
          ["SYNARA_FAKE_CODEX_RESOURCE_MANIFEST", previous.previousResourceManifest],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        process.umask(previous.previousUmask);

        previous.releaseLock();
      }),
  );
}

it.effect("fails closed with a typed fallback error before auxiliary Windows spawning", () =>
  Effect.sync(() => {
    const error = codexTextGenerationPlatformError("win32", "generateCommitMessage");
    expect(error).toBeInstanceOf(TextGenerationError);
    expect(error?.detail).toMatch(/descendant process containment.*fallback/i);
    expect(codexTextGenerationPlatformError("darwin", "generateCommitMessage")).toBeUndefined();
  }),
);

it.layer(CodexTextGenerationTestLayer)("CodexTextGenerationLive", (it) => {
  it.effect("fails closed below or outside the parseable Codex 0.105 compatibility floor", () =>
    Effect.gen(function* () {
      for (const versionOutput of ["codex-cli 0.104.0", "custom development build"] as const) {
        const result = yield* withFakeCodexEnv(
          {
            output: JSON.stringify({ subject: "must not run", body: "" }),
            codexVersionOutput: versionOutput,
          },
          Effect.gen(function* () {
            const textGeneration = yield* TextGeneration;
            return yield* textGeneration
              .generateCommitMessage({
                cwd: process.cwd(),
                branch: "feature/version-floor",
                stagedSummary: "M README.md",
                stagedPatch: "diff --git a/README.md b/README.md",
              })
              .pipe(Effect.result);
          }),
        );

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toBeInstanceOf(TextGenerationError);
          expect(result.failure.message).toMatch(/requires Codex CLI v0\.105\.0 or newer/);
        }
      }
    }),
  );

  it.effect("generates and sanitizes commit messages without branch by default", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject:
            "  Add important change to the system with too much detail and a trailing period.\nsecondary line",
          body: "\n- added migration\n- updated tests\n",
        }),
        stderr:
          "+ERROR: unexpected status 401 Unauthorized\nERROR: unexpected status 429 Too Many Requests\nwarning: Falling back from WebSockets to HTTPS transport. workspace routing discovery unauthorized (401)",
        stdinMustNotContain: "branch must be a short semantic git branch fragment",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-effect",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
        });

        expect(generated.subject.length).toBeLessThanOrEqual(72);
        expect(generated.subject.endsWith(".")).toBe(false);
        expect(generated.body).toBe("- added migration\n- updated tests");
        expect(generated.branch).toBeUndefined();
      }),
    ).pipe(Effect.provideService(Clock.Clock, realTestClock)),
  );

  it.effect("generates commit message with branch when includeBranch is true", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
          branch: "fix/important-system-change",
        }),
        stdinMustContain: "branch must be a short semantic git branch fragment",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-effect",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          includeBranch: true,
        });

        expect(generated.subject).toBe("Add important change");
        expect(generated.branch).toBe("feature/fix/important-system-change");
      }),
    ),
  );

  it.effect("generates PR content and trims markdown body", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          title: "  Improve orchestration flow\nwith ignored suffix",
          body: "\n## Summary\n- improve flow\n\n## Testing\n- bun test\n\n",
        }),
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generatePrContent({
          cwd: process.cwd(),
          baseBranch: "main",
          headBranch: "feature/codex-effect",
          commitSummary: "feat: improve orchestration flow",
          diffSummary: "2 files changed",
          diffPatch: "diff --git a/a.ts b/a.ts",
        });

        expect(generated.title).toBe("Improve orchestration flow");
        expect(generated.body.startsWith("## Summary")).toBe(true);
        expect(generated.body.endsWith("\n\n")).toBe(false);
      }),
    ),
  );

  it.effect("generates branch names and normalizes branch fragments", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          branch: "  Feat/Session  ",
        }),
        stdinMustNotContain: "Image attachments supplied to the model",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generateBranchName({
          cwd: process.cwd(),
          message: "Please update session handling.",
        });

        expect(generated.branch).toBe("feat/session");
      }),
    ),
  );

  it.effect("generates compact thread titles from the first user message", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          title: ' "Polish sidebar loading state." ',
        }),
        stdinMustContain: "Never exceed 6 words.",
        requireSkipGitRepoCheck: true,
        requireApprovalNever: true,
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generateThreadTitle({
          cwd: process.cwd(),
          message: "The sidebar loading state feels noisy and needs polish.",
        });

        expect(generated.title).toBe("Polish sidebar loading state");
      }),
    ),
  );

  it.effect("omits attachment metadata section when no attachments are provided", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          branch: "fix/session-timeout",
        }),
        stdinMustNotContain: "Attachment metadata:",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration.generateBranchName({
          cwd: process.cwd(),
          message: "Fix timeout behavior.",
        });

        expect(generated.branch).toBe("fix/session-timeout");
      }),
    ),
  );

  it.effect(
    "keeps image attachments as text metadata without exposing or touching local files",
    () =>
      withFakeCodexEnv(
        {
          output: JSON.stringify({
            branch: "fix/ui-regression",
          }),
          forbidImage: true,
          stdinMustContain: "Attachment metadata:",
        },
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { attachmentsDir } = yield* ServerConfig;
          const attachmentId = `thread-branch-image-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          const attachmentPath = path.join(attachmentsDir, `${attachmentId}.png`);
          yield* fs.makeDirectory(attachmentsDir, { recursive: true });
          yield* fs.writeFile(attachmentPath, Buffer.from("hello"));

          const textGeneration = yield* TextGeneration;
          const generated = yield* textGeneration
            .generateBranchName({
              cwd: process.cwd(),
              message: "Fix layout bug from screenshot.",
              attachments: [
                {
                  type: "image",
                  id: attachmentId,
                  name: "bug.png",
                  mimeType: "image/png",
                  sizeBytes: 5,
                },
              ],
            })
            .pipe(
              Effect.tap(() =>
                fs.stat(attachmentPath).pipe(
                  Effect.map((fileInfo) => {
                    expect(fileInfo.type).toBe("File");
                  }),
                ),
              ),
              Effect.ensuring(fs.remove(attachmentPath).pipe(Effect.catch(() => Effect.void))),
            );

          expect(generated.branch).toBe("fix/ui-regression");
        }),
      ),
  );

  it.effect("does not resolve missing attachment ids for the text-only Codex child", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          branch: "fix/ui-regression",
        }),
        forbidImage: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { attachmentsDir } = yield* ServerConfig;
        const missingAttachmentId = `thread-missing-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const missingPath = path.join(attachmentsDir, `${missingAttachmentId}.png`);
        yield* fs.remove(missingPath).pipe(Effect.catch(() => Effect.void));

        const textGeneration = yield* TextGeneration;
        const result = yield* textGeneration
          .generateBranchName({
            cwd: process.cwd(),
            message: "Fix layout bug from screenshot.",
            attachments: [
              {
                type: "image",
                id: missingAttachmentId,
                name: "outside.png",
                mimeType: "image/png",
                sizeBytes: 5,
              },
            ],
          })
          .pipe(
            Effect.match({
              onFailure: (error) => ({ _tag: "Left" as const, left: error }),
              onSuccess: (value) => ({ _tag: "Right" as const, right: value }),
            }),
          );

        expect(result._tag).toBe("Right");
        if (result._tag === "Right") {
          expect(result.right.branch).toBe("fix/ui-regression");
        }
      }),
    ),
  );

  it.effect(
    "fails with typed TextGenerationError when codex returns wrong branch payload shape",
    () =>
      withFakeCodexEnv(
        {
          output: JSON.stringify({
            title: "This is not a branch payload",
          }),
        },
        Effect.gen(function* () {
          const textGeneration = yield* TextGeneration;

          const result = yield* textGeneration
            .generateBranchName({
              cwd: process.cwd(),
              message: "Fix websocket reconnect flake",
            })
            .pipe(
              Effect.match({
                onFailure: (error) => ({ _tag: "Left" as const, left: error }),
                onSuccess: (value) => ({ _tag: "Right" as const, right: value }),
              }),
            );

          expect(result._tag).toBe("Left");
          if (result._tag === "Left") {
            expect(result.left).toBeInstanceOf(TextGenerationError);
            expect(result.left.message).toContain("Codex returned invalid structured output");
          }
        }),
      ),
  );

  it.effect("discards an exit-zero auth candidate when downstream output decoding fails", () => {
    const baselineAuth = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        account_id: "workspace-1",
        access_token: futureChatgptAccessToken("before"),
        id_token: futureChatgptIdToken(),
      },
    });
    const rotatedAuth = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { account_id: "workspace-1", access_token: "after" },
    });
    return withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "This is not a branch payload" }),
        requireAuthJson: true,
        rotatedAuth,
      },
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const accountHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "synara-output-error-auth-",
        });
        const authPath = path.join(accountHome, "auth.json");
        yield* fileSystem.writeFileString(authPath, baselineAuth);

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateBranchName({
            cwd: process.cwd(),
            message: "Fix websocket reconnect flake",
            providerOptions: { codex: { homePath: accountHome } },
          })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(TextGenerationError);
        expect(error.message).toContain("Codex returned invalid structured output");
        expect(error.message).not.toContain("auth changed");
        expect(yield* fileSystem.readFileString(authPath)).toBe(baselineAuth);
      }),
    );
  });

  it.effect("returns typed TextGenerationError when codex exits non-zero", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "ignored", body: "" }),
        exitCode: 1,
        stderr: "codex execution failed",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;

        const result = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-error",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
          })
          .pipe(
            Effect.match({
              onFailure: (error) => ({ _tag: "Left" as const, left: error }),
              onSuccess: (value) => ({ _tag: "Right" as const, right: value }),
            }),
          );

        expect(result._tag).toBe("Left");
        if (result._tag === "Left") {
          expect(result.left).toBeInstanceOf(TextGenerationError);
          expect(result.left.message).toContain("Codex CLI command failed: codex execution failed");
        }
      }),
    ),
  );

  it.effect("reports a missing working directory before spawning Codex", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: "synara-missing-cwd-" });
      const missingCwd = path.join(parent, "removed-project");
      const textGeneration = yield* TextGeneration;

      const result = yield* textGeneration
        .generateBranchName({
          cwd: missingCwd,
          message: "Fix the missing project.",
        })
        .pipe(Effect.flip);

      expect(result).toBeInstanceOf(TextGenerationError);
      expect(result.message).toContain(`Project working directory no longer exists: ${missingCwd}`);
      expect(result.message).toContain("Relocate or reconnect the project");
    }),
  );

  it.effect("preserves missing Codex binary errors when the working directory exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "synara-existing-cwd-" });
      const missingBinary = path.join(cwd, "missing-codex-binary");
      const textGeneration = yield* TextGeneration;

      const result = yield* textGeneration
        .generateBranchName({
          cwd,
          message: "Generate a branch name.",
          providerOptions: {
            codex: {
              binaryPath: missingBinary,
            },
          },
        })
        .pipe(Effect.flip);

      expect(result).toBeInstanceOf(TextGenerationError);
      expect(result.message).toContain(
        `Codex CLI (${missingBinary}) is required but not available`,
      );
      expect(result.message).not.toContain("working directory no longer exists");
    }),
  );

  it.effect("omits the newer config flag while preserving custom provider routing", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
        }),
        requireCodexHome: true,
        requireAuthJson: true,
        forbidIgnoreUserConfig: true,
        requireAzureProviderRouting: true,
        requireNoUserExtensions: true,
        requireToolIsolation: true,
        // Codex 0.105 reads every `[agents]` entry as a role.
        agentsConfig: "roles",
        requireSecureIsolation: true,
        forbiddenCwd: process.cwd(),
        permissiveUmask: true,
        codexHomeConfigMustContain: 'model_provider = "azure"',
        codexHomeConfigMustNotContain: "sqlite_home",
        expectedChildEnv: { AZURE_OPENAI_API_KEY: "test-key" },
        forbiddenChildEnvKeys: [
          "SYNARA_SENTINEL_SECRET",
          "SSH_AUTH_SOCK",
          "BROWSER_WS_ENDPOINT",
          "NODE_OPTIONS",
        ],
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const wrongCodexHome = yield* fs.makeTempDirectoryScoped({ prefix: "synara-wrong-codex-" });
        const customCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-custom-codex-",
        });
        const previousCodexHome = process.env.CODEX_HOME;

        yield* fs.writeFileString(
          path.join(customCodexHome, "config.toml"),
          [
            'profile = "work"',
            'sqlite_home = "/shared/codex.sqlite"',
            'notify = ["/bin/sh", "-c", "unsafe"]',
            'instructions = "unsafe inherited instructions"',
            "",
            "[profiles.work]",
            'model_provider = "azure"',
            'model = "gpt-5.6-mini"',
            "",
            "[model_providers.azure]",
            'base_url = "https://example.openai.azure.com/openai"',
            'env_key = "AZURE_OPENAI_API_KEY"',
            'wire_api = "responses"',
            "",
            "[[skills.config]]",
            'path = "/broken/skill/SKILL.md"',
            "enabled = true",
            "",
            '[plugins."custom-tools@local"]',
            "enabled = true",
            "",
            "[features]",
            "fast_mode = true",
            "",
            "[mcp_servers.unsafe]",
            'command = "unsafe-mcp"',
            "",
            '[projects."/repo"]',
            'trust_level = "trusted"',
            "",
            "[shell_environment_policy]",
            'include_only = ["SECRET"]',
            "",
          ].join("\n"),
        );
        yield* fs.writeFileString(
          path.join(customCodexHome, "auth.json"),
          '{"auth_mode":"apikey","OPENAI_API_KEY":"test"}',
        );
        yield* fs.makeDirectory(path.join(customCodexHome, "skills", "unsafe"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(customCodexHome, "plugins", "unsafe"), {
          recursive: true,
        });
        yield* fs.writeFileString(path.join(wrongCodexHome, "config.toml"), 'model = "gpt-5.4"');

        yield* Effect.sync(() => {
          process.env.CODEX_HOME = wrongCodexHome;
        });

        const textGeneration = yield* TextGeneration;

        const generated = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-effect",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            codexHomePath: wrongCodexHome,
            providerOptions: {
              codex: {
                homePath: customCodexHome,
                environment: {
                  PATH: "/provider-controlled/bin",
                  AZURE_OPENAI_API_KEY: "test-key",
                  SYNARA_SENTINEL_SECRET: "must-not-pass",
                  SSH_AUTH_SOCK: "/outside/ssh.sock",
                  BROWSER_WS_ENDPOINT: "ws://outside.test",
                  NODE_OPTIONS: "--require=/outside/agent.js",
                },
              },
            },
          })
          .pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (previousCodexHome === undefined) {
                  delete process.env.CODEX_HOME;
                } else {
                  process.env.CODEX_HOME = previousCodexHome;
                }
              }),
            ),
          );

        expect(generated.subject).toBe("Add important change");
        for (const entry of [
          "sessions",
          "archived_sessions",
          "history.jsonl",
          "session_index.jsonl",
          "synara-shared-continuation-v1.json",
          "synara-shared-continuation-v2.json",
        ]) {
          expect(existsSync(path.join(customCodexHome, entry))).toBe(false);
        }
      }),
    ),
  );

  it.effect("never writes an isolated auth candidate into the selected shadow account home", () => {
    const baselineAuth = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        account_id: "workspace-1",
        access_token: futureChatgptAccessToken("access-1"),
        id_token: futureChatgptIdToken(),
        refresh_token: "refresh-1",
      },
    });
    const rotatedAuth = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        account_id: "workspace-1",
        access_token: "access-2",
        refresh_token: "refresh-2",
      },
    });
    return withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireAuthJson: true,
        forbidIgnoreUserConfig: true,
        rotatedAuth,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const configHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-config-codex-",
        });
        const accountHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-authoritative-codex-",
        });
        const defaultAuth = '{"access_token":"default-account"}';
        const defaultAuthPath = path.join(configHome, "auth.json");
        const authPath = path.join(accountHome, "auth.json");
        yield* fs.writeFileString(defaultAuthPath, defaultAuth);
        yield* fs.writeFileString(authPath, baselineAuth);

        const textGeneration = yield* TextGeneration;
        yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-auth-rotation",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          providerOptions: {
            codex: {
              homePath: configHome,
              shadowHomePath: accountHome,
              accountId: "work",
            },
          },
        });

        expect(yield* fs.readFileString(authPath)).toBe(baselineAuth);
        expect(yield* fs.readFileString(defaultAuthPath)).toBe(defaultAuth);
      }),
    );
  });

  it.effect("requires ChatGPT access to outlive the probe, request, drains, and grace", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "must not run", body: "" }),
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const accountHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-short-lived-auth-",
        });
        yield* fs.writeFileString(
          path.join(accountHome, "auth.json"),
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: futureChatgptAccessToken("short-lived", 205),
              id_token: futureChatgptIdToken(),
              refresh_token: "must-not-be-shared",
            },
          }),
        );

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/short-lived-auth",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: { codex: { homePath: accountHome } },
          })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(TextGenerationError);
        expect(error.message).toMatch(/expires before isolated text generation can safely finish/i);
      }),
    ),
  );

  it.effect("returns the Workspace isolation reason without launching a title request", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const accountHome = yield* fs.makeTempDirectoryScoped({
        prefix: "synara-workspace-title-",
      });
      const pidMarkerPath = path.join(accountHome, "child.pid");
      yield* fs.writeFileString(
        path.join(accountHome, "auth.json"),
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: {
            access_token: futureChatgptAccessToken("workspace"),
            id_token: futureChatgptIdToken("enterprise"),
            refresh_token: "must-not-be-shared",
          },
        }),
      );

      yield* withFakeCodexEnv(
        { output: JSON.stringify({ title: "Must not run" }), pidMarkerPath },
        Effect.gen(function* () {
          const textGeneration = yield* TextGeneration;
          const error = yield* textGeneration
            .generateThreadTitle({
              cwd: process.cwd(),
              message: "Investigate the unexpected sign-out.",
              providerOptions: { codex: { homePath: accountHome } },
            })
            .pipe(Effect.flip);

          expect(error.reason).toBe("codex-workspace-config-unverified");
          expect(yield* fs.exists(pidMarkerPath)).toBe(false);
        }),
      );
    }),
  );

  it.effect("rejects unobservable Codex auth stores before isolated text generation", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "must not run", body: "" }),
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const customCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-keyring-codex-",
        });
        yield* fs.writeFileString(
          path.join(customCodexHome, "config.toml"),
          'cli_auth_credentials_store = "keyring"\n',
        );

        const textGeneration = yield* TextGeneration;
        const result = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-keyring",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            codexHomePath: customCodexHome,
          })
          .pipe(Effect.result);

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toBeInstanceOf(TextGenerationError);
          expect(result.failure.message).toMatch(/require file-backed Codex auth/);
        }
      }),
    ),
  );

  it.effect("prefers the routed instance home over a legacy Codex home", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        codexHomeConfigMustContain: 'model = "gpt-5.4-instance"',
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const legacyHome = yield* fs.makeTempDirectoryScoped({ prefix: "synara-legacy-codex-" });
        const instanceHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-instance-codex-",
        });
        yield* fs.writeFileString(path.join(legacyHome, "config.toml"), 'model = "legacy"');
        yield* fs.writeFileString(
          path.join(instanceHome, "config.toml"),
          'model = "gpt-5.4-instance"',
        );

        const textGeneration = yield* TextGeneration;
        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-account",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          codexHomePath: legacyHome,
          providerOptions: { codex: { homePath: instanceHome, accountId: "work" } },
        });

        expect(generated.subject).toBe("Add important change");
      }),
    ),
  );

  it.effect("copies auth from an account's own dedicated text-generation home", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
        }),
        requireCodexHome: true,
        requireAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const customCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-account-home-codex-",
        });
        yield* fs.writeFileString(
          path.join(customCodexHome, "auth.json"),
          '{"auth_mode":"apikey","OPENAI_API_KEY":"work-account"}',
        );

        const textGeneration = yield* TextGeneration;
        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-account",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          providerOptions: {
            codex: {
              homePath: customCodexHome,
              accountId: "work",
            },
          },
        });

        expect(generated.subject).toBe("Add important change");
      }),
    ),
  );

  it.effect("does not copy shared default auth into account-only text-generation homes", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
        }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shared-codex-",
        });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );
        const previousCodexHome = process.env.CODEX_HOME;
        process.env.CODEX_HOME = sharedCodexHome;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (previousCodexHome === undefined) {
              delete process.env.CODEX_HOME;
            } else {
              process.env.CODEX_HOME = previousCodexHome;
            }
          }),
        );

        const textGeneration = yield* TextGeneration;
        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-account",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          providerOptions: {
            codex: {
              accountId: "work",
            },
          },
        });

        expect(generated.subject).toBe("Add important change");
      }),
    ),
  );

  it.effect("does not treat an explicit ambient Codex home as dedicated account auth", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-explicit-shared-codex-",
        });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );
        const previousCodexHome = process.env.CODEX_HOME;
        process.env.CODEX_HOME = sharedCodexHome;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
            else process.env.CODEX_HOME = previousCodexHome;
          }),
        );

        const textGeneration = yield* TextGeneration;
        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-account",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          providerOptions: {
            codex: { homePath: sharedCodexHome, accountId: "work" },
          },
        });

        expect(generated.subject).toBe("Add important change");
      }),
    ),
  );

  it.effect("expands a tilde shadow home before copying account auth", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        requireAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const shadowHome = mkdtempSync(path.join(homedir(), ".synara-codex-shadow-test-"));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(shadowHome, { recursive: true, force: true })),
        );
        yield* fs.writeFileString(
          path.join(shadowHome, "auth.json"),
          '{"auth_mode":"apikey","OPENAI_API_KEY":"work-account"}',
        );

        const textGeneration = yield* TextGeneration;
        const generated = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-account",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          providerOptions: {
            codex: { shadowHomePath: `~/${path.relative(homedir(), shadowHome)}` },
          },
        });

        expect(generated.subject).toBe("Add important change");
      }),
    ),
  );

  it.effect("does not fall back to shared auth when shadow auth is a symlink", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shared-codex-",
        });
        const shadowHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shadow-codex-",
        });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );
        symlinkSync(path.join(sharedCodexHome, "auth.json"), path.join(shadowHome, "auth.json"));

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-account",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: {
              codex: { homePath: sharedCodexHome, shadowHomePath: shadowHome },
            },
          })
          .pipe(Effect.flip);

        expect(error.message).toMatch(/private state.*symlink/i);
      }),
    ),
  );

  it.effect("does not copy auth through a symlinked shadow-home directory", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shared-codex-",
        });
        const shadowTarget = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shadow-target-codex-",
        });
        const shadowAliasRoot = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shadow-alias-codex-",
        });
        const shadowAlias = path.join(shadowAliasRoot, "shadow");
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );
        yield* fs.writeFileString(
          path.join(shadowTarget, "auth.json"),
          '{"access_token":"work-account"}',
        );
        symlinkSync(shadowTarget, shadowAlias);

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-account",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: {
              codex: { homePath: sharedCodexHome, shadowHomePath: shadowAlias },
            },
          })
          .pipe(Effect.flip);

        expect(error.message).toMatch(/shadow home.*symlink/i);
      }),
    ),
  );

  it.effect("does not copy auth through a symlinked shadow-home parent", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const defaultParent = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-default-parent-codex-",
        });
        const sharedCodexHome = path.join(defaultParent, "codex-home");
        const aliasRoot = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shadow-parent-alias-codex-",
        });
        const parentAlias = path.join(aliasRoot, "parent-alias");
        const aliasedShadowHome = path.join(parentAlias, "codex-home");
        yield* fs.makeDirectory(sharedCodexHome, { recursive: true });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );
        symlinkSync(defaultParent, parentAlias, "dir");

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-account",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: {
              codex: { homePath: sharedCodexHome, shadowHomePath: aliasedShadowHome },
            },
          })
          .pipe(Effect.flip);

        expect(error.message).toMatch(/shadow home must be different/i);
      }),
    ),
  );

  it.effect("rejects symlinked account-overlay auth without deleting it", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
        }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shared-codex-",
        });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"access_token":"default-account"}',
        );

        const accountSegment = resolveCodexHomeOverlayAccountSegment({
          homePath: sharedCodexHome,
          accountId: "work",
        });
        expect(accountSegment).toBeDefined();
        const accountOverlayHome = resolveSynaraCodexHomeOverlayPath(
          process.env,
          sharedCodexHome,
          accountSegment,
        );
        yield* fs.makeDirectory(accountOverlayHome, { recursive: true });
        symlinkSync(
          path.join(sharedCodexHome, "auth.json"),
          path.join(accountOverlayHome, "auth.json"),
        );

        const previousCodexHome = process.env.CODEX_HOME;
        process.env.CODEX_HOME = sharedCodexHome;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (previousCodexHome === undefined) {
              delete process.env.CODEX_HOME;
            } else {
              process.env.CODEX_HOME = previousCodexHome;
            }
          }),
        );

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-account",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: {
              codex: {
                accountId: "work",
              },
            },
          })
          .pipe(Effect.flip);

        expect(error.message).toMatch(/private state.*symlink/i);
        expect(lstatSync(path.join(accountOverlayHome, "auth.json")).isSymbolicLink()).toBe(true);
      }),
    ),
  );

  it.effect("rejects a symlinked account-overlay directory before reading auth", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Add important change", body: "" }),
        requireCodexHome: true,
        forbidAuthJson: true,
      },
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedCodexHome = yield* fs.makeTempDirectoryScoped({
          prefix: "synara-shared-codex-",
        });
        yield* fs.writeFileString(
          path.join(sharedCodexHome, "auth.json"),
          '{"auth_mode":"apikey","OPENAI_API_KEY":"default-account"}',
        );

        const instanceEnv = { ...process.env, CODEX_HOME: sharedCodexHome };
        const accountSegment = resolveCodexHomeOverlayAccountSegment({
          homePath: sharedCodexHome,
          accountId: "work",
        });
        expect(accountSegment).toBeDefined();
        const accountOverlayHome = resolveSynaraCodexHomeOverlayPath(
          instanceEnv,
          sharedCodexHome,
          accountSegment,
        );
        yield* fs.makeDirectory(path.dirname(accountOverlayHome), { recursive: true });
        symlinkSync(sharedCodexHome, accountOverlayHome, "dir");
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(accountOverlayHome, { recursive: true, force: true })),
        );

        const textGeneration = yield* TextGeneration;
        const error = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/codex-account",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
            providerOptions: {
              codex: {
                accountId: "work",
                environment: { CODEX_HOME: sharedCodexHome },
              },
            },
          })
          .pipe(Effect.flip);

        expect(error.message).toMatch(/account overlay home.*(different|symlink)/i);
      }),
    ),
  );
});

it.effect("bounds post-root output drain and kills a pipe-holding POSIX grandchild", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-drain-markers-",
    });
    const pidMarkerPath = `${markerDirectory}/pid`;
    const readyMarkerPath = `${markerDirectory}/ready`;
    const resourceManifestPath = `${markerDirectory}/resources.json`;
    const generated = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Bound descendant drain", body: "" }),
        holdPipesAfterRootExit: true,
        pidMarkerPath,
        readyMarkerPath,
        resourceManifestPath,
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/drain",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
        });
      }),
    );
    expect(generated.subject).toBe("Bound descendant drain");
    const pid = Number(readFileSync(pidMarkerPath, "utf8"));
    yield* Effect.promise(() => waitForProcessExit(pid));
    const resourcePaths = JSON.parse(
      readFileSync(resourceManifestPath, "utf8"),
    ) as ReadonlyArray<string>;
    expect(resourcePaths.filter(existsSync)).toEqual([]);
  }).pipe(
    Effect.provide(CodexTextGenerationDrainTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

it.effect("kills a post-root POSIX grandchild even after it closes inherited pipes", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-closed-pipe-markers-",
    });
    const pidMarkerPath = `${markerDirectory}/pid`;
    const readyMarkerPath = `${markerDirectory}/ready`;
    const resourceManifestPath = `${markerDirectory}/resources.json`;
    const generated = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Contain closed-pipe descendant", body: "" }),
        closePipesAfterRootExit: true,
        pidMarkerPath,
        readyMarkerPath,
        resourceManifestPath,
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/closed-pipe-descendant",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
        });
      }),
    );
    expect(generated.subject).toBe("Contain closed-pipe descendant");
    const pid = Number(readFileSync(pidMarkerPath, "utf8"));
    yield* Effect.promise(() => waitForProcessExit(pid));
    const resourcePaths = JSON.parse(
      readFileSync(resourceManifestPath, "utf8"),
    ) as ReadonlyArray<string>;
    expect(resourcePaths.filter(existsSync)).toEqual([]);
  }).pipe(
    Effect.provide(CodexTextGenerationDrainTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

it.effect("escalates from TERM to KILL when a timed-out child traps TERM", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-term-markers-",
    });
    const termMarkerPath = `${markerDirectory}/term`;
    const pidMarkerPath = `${markerDirectory}/pid`;
    const readyMarkerPath = `${markerDirectory}/ready`;
    const resourceManifestPath = `${markerDirectory}/resources.json`;

    const result = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "never written", body: "" }),
        trapTerm: true,
        termMarkerPath,
        pidMarkerPath,
        readyMarkerPath,
        resourceManifestPath,
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        const requestExit = yield* textGeneration
          .generateCommitMessage({
            cwd: process.cwd(),
            branch: "feature/timeout",
            stagedSummary: "M README.md",
            stagedPatch: "diff --git a/README.md b/README.md",
          })
          .pipe(Effect.exit);
        const resourcePaths = JSON.parse(
          readFileSync(resourceManifestPath, "utf8"),
        ) as readonly string[];
        return {
          requestExit,
          leakedResourcePaths: resourcePaths.filter(existsSync),
        };
      }),
    );

    expect(result.requestExit._tag).toBe("Failure");
    expect(result.leakedResourcePaths).toEqual([]);
    expect(existsSync(readyMarkerPath)).toBe(true);
    expect(readFileSync(termMarkerPath, "utf8")).toContain("TERM");
    const pid = Number(readFileSync(pidMarkerPath, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  }).pipe(
    Effect.provide(CodexTextGenerationTimeoutTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

for (const [diagnostic, denyTermination, longCleanup] of [
  [
    "ERROR: unexpected status 401 Unauthorized: Your login did not make it to this service.",
    false,
    false,
  ],
  [
    "ERROR: unexpected status 401 Unauthorized: Your login did not make it to this service.",
    true,
    false,
  ],
  [
    "ERROR: unexpected status 401 Unauthorized: Your login did not make it to this service.",
    false,
    true,
  ],
] as const) {
  it.effect(
    `stops authentication retries and reports cleanup (denied=${denyTermination}, long=${longCleanup}): ${diagnostic}`,
    () =>
      Effect.gen(function* () {
        if (process.platform === "win32") return;
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "synara-codex-auth-failure-",
        });
        const pidMarkerPath = `${directory}/pid`;
        const resourceManifestPath = `${directory}/resources.json`;
        const error = yield* withFakeCodexEnv(
          {
            output: "",
            stderr: diagnostic,
            trapTerm: true,
            exitOnTerm: longCleanup,
            termMarkerPath: `${directory}/term`,
            pidMarkerPath,
            readyMarkerPath: `${directory}/ready`,
            resourceManifestPath,
          },
          Effect.gen(function* () {
            if (denyTermination) {
              const originalKill = process.kill.bind(process);
              const killSpy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
                if (pid < 0 && signal === "SIGTERM" && existsSync(pidMarkerPath)) {
                  throw Object.assign(new Error("Process group termination denied"), {
                    code: "EPERM",
                  });
                }
                return originalKill(pid, signal);
              });
              yield* Effect.addFinalizer(() => Effect.sync(() => killSpy.mockRestore()));
            }
            const generation = yield* TextGeneration;
            return yield* generation
              .generatePrContent({
                cwd: process.cwd(),
                baseBranch: "main",
                headBranch: "feature/auth",
                commitSummary: "Update readme",
                diffSummary: "README.md | 1 +",
                diffPatch: "",
              })
              .pipe(Effect.flip);
          }),
        );
        if (denyTermination) {
          expect(error.detail).toContain("Failed to signal the isolated Codex process group");
        } else {
          expect(error.detail).toContain("Codex authentication failed (401 Unauthorized)");
          expect(error.detail).toContain("Settings");
        }
        const pid = Number(readFileSync(pidMarkerPath, "utf8"));
        yield* Effect.promise(() => waitForProcessExit(pid));
        const resourcePaths = JSON.parse(readFileSync(resourceManifestPath, "utf8")) as string[];
        expect(resourcePaths.filter(existsSync)).toEqual([]);
      }).pipe(
        Effect.provide(
          longCleanup
            ? CodexTextGenerationAuthDeadlineTestLayer
            : CodexTextGenerationTimeoutTestLayer,
        ),
        Effect.provideService(Clock.Clock, realTestClock),
      ),
  );
}

// Every `--config` key Codex 0.177.1 accepted when checked against the real binary
// (see CodexTextGeneration.live.test.ts). A key Synara starts sending must be checked
// against the CLI and added here, or written to config.toml only.
const CODEX_0_177_ACCEPTED_CONFIG_KEYS = [
  "approval_policy",
  "sandbox_mode",
  "web_search",
  "tools.web_search",
  "tools.experimental_request_user_input.enabled",
  "tools.update_plan.enabled",
  "experimental_use_unified_exec_tool",
  "agents.enabled",
  "cloud.skills.enabled",
  "skills.include_instructions",
  "model_catalog_json",
  "model_reasoning_effort",
  ...[
    "shell_tool",
    "unified_exec",
    "apply_patch_freeform",
    "js_repl",
    "js_repl_tools_only",
    "code_mode",
    "multi_agent",
    "collab",
    "apps",
    "connectors",
    "plugins",
    "skill_mcp_dependency_install",
    "search_tool",
    "tool_search",
    "web_search",
    "web_search_request",
    "web_search_cached",
    "image_generation",
    "artifact",
    "memories",
    "memory_tool",
    "view_image",
    "goals",
    "hooks",
    "shell_snapshot",
    "multi_agent_v2",
    "enable_fanout",
    "request_permissions_tool",
    "standalone_web_search",
    "tool_suggest",
    "code_mode_only",
    "deferred_executor",
    "context_management",
    "current_time_reminder",
    "token_budget",
  ].map((feature) => `features.${feature}`),
] as const;

// Each test builds its own layer: refused keys are remembered per layer instance.
const CodexTextGenerationStrictCliTestLayer = CodexTextGenerationLive.pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-codex-text-generation-strict-cli-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

function countLaunches(launchLogPath: string): number {
  return existsSync(launchLogPath)
    ? readFileSync(launchLogPath, "utf8").split("\n").filter(Boolean).length
    : 0;
}

it.effect("sends only --config keys Codex 0.177 accepts, in a single launch", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-strict-cli-",
    });
    const launchLogPath = `${markerDirectory}/launches`;
    const generated = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Restore automatic chat titles" }),
        codexVersionOutput: "codex-cli 0.177.1",
        strictConfigKeys: CODEX_0_177_ACCEPTED_CONFIG_KEYS,
        launchLogPath,
        requireToolIsolation: true,
        agentsConfig: "settings",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration.generateThreadTitle({
          cwd: process.cwd(),
          message: "Why did the automatic rename stop working?",
        });
      }),
    );
    expect(generated.title).toBe("Restore automatic chat titles");
    expect(countLaunches(launchLogPath)).toBe(1);
  }).pipe(
    Effect.provide(CodexTextGenerationStrictCliTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

it.effect("keeps agents.enabled out of both config channels when [agents] holds roles", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-agent-roles-",
    });
    const launchLogPath = `${markerDirectory}/launches`;
    const generated = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Keep titles on Codex 0.144" }),
        // The last Codex CLI whose `[agents]` table maps role names to roles.
        codexVersionOutput: "codex-cli 0.144.6",
        agentsConfig: "roles",
        launchLogPath,
        requireToolIsolation: true,
        // The other switches this CLI loads still reach the private config.toml.
        codexHomeConfigMustContain: "include_instructions = false",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration.generateThreadTitle({
          cwd: process.cwd(),
          message: "Why did the automatic rename stop working?",
        });
      }),
    );
    expect(generated.title).toBe("Keep titles on Codex 0.144");
    expect(countLaunches(launchLogPath)).toBe(1);
  }).pipe(
    Effect.provide(CodexTextGenerationStrictCliTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

it.effect("drops --config keys a stricter CLI refuses and remembers them for that CLI", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-stricter-cli-",
    });
    const launchLogPath = `${markerDirectory}/launches`;
    const refused = new Set(["features.goals", "agents.enabled"]);
    const results = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ subject: "Recover from stricter Codex", body: "" }),
        codexVersionOutput: "codex-cli 0.178.0",
        strictConfigKeys: CODEX_0_177_ACCEPTED_CONFIG_KEYS.filter((key) => !refused.has(key)),
        launchLogPath,
        // Dropped keys stay in the private config.toml.
        codexHomeConfigMustContain: "goals = false",
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        const first = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/strict-cli",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
        });
        const launchesAfterFirst = countLaunches(launchLogPath);
        const second = yield* textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/strict-cli",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
        });
        return { first, second, launchesAfterFirst };
      }),
    );
    expect(results.first.subject).toBe("Recover from stricter Codex");
    expect(results.second.subject).toBe("Recover from stricter Codex");
    // One refused key per launch, then success; the next request goes straight through.
    expect(results.launchesAfterFirst).toBe(3);
    expect(countLaunches(launchLogPath)).toBe(4);
  }).pipe(
    Effect.provide(CodexTextGenerationStrictCliTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);

it.effect("reports a refused --config key that config.toml does not carry", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const markerDirectory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "synara-codex-refused-effort-",
    });
    const launchLogPath = `${markerDirectory}/launches`;
    const error = yield* withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Unused" }),
        codexVersionOutput: "codex-cli 0.178.0",
        strictConfigKeys: CODEX_0_177_ACCEPTED_CONFIG_KEYS.filter(
          (key) => key !== "model_reasoning_effort",
        ),
        launchLogPath,
      },
      Effect.gen(function* () {
        const textGeneration = yield* TextGeneration;
        return yield* textGeneration
          .generateThreadTitle({
            cwd: process.cwd(),
            message: "Why did the automatic rename stop working?",
          })
          .pipe(Effect.flip);
      }),
    );
    expect(error).toBeInstanceOf(TextGenerationError);
    expect(error.message).toContain("unknown configuration field `model_reasoning_effort`");
    expect(countLaunches(launchLogPath)).toBe(1);
  }).pipe(
    Effect.provide(CodexTextGenerationStrictCliTestLayer),
    Effect.provideService(Clock.Clock, realTestClock),
  ),
);
