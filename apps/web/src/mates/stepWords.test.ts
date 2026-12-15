import { describe, expect, it } from "vitest";

import { STEP_MAX, commandStep, stepWords, type StepSource } from "./stepWords";

/** A Claude tool call: its name and the input the adapter summarized as `Name: {json}`. */
const claude = (toolName: string, input: unknown): StepSource => ({
  toolName,
  detail: `${toolName}: ${JSON.stringify(input)}`,
});

describe("commandStep", () => {
  it("summarizes combined checks from Codex and Claude without exposing incomplete Bash input", () => {
    expect(stepWords({ toolName: "Bash", command: "Bash: {}", detail: "Bash: {}" })).toBe(
      "Preparing a command",
    );
    expect(stepWords(claude("Bash", {}))).toBe("Preparing a command");
    expect(commandStep("/bin/zsh -lc 'cat README.md version.txt && npm test'")).toBe(
      "Checking files and tests",
    );
    expect(
      commandStep("cd /repo && cat README.md && echo ---- && cat version.txt && npm test 2>&1"),
    ).toBe("Checking files and tests");
    expect(commandStep("cat README.md version.txt")).toBe("Reading README.md and version.txt");
    expect(commandStep("cat README.md && cat test")).toBe("Reading README.md");
  });

  it("names the file read and the pattern searched", () => {
    expect(commandStep("/bin/zsh -lc 'cd /r && sed -n 1,80p README.md'")).toBe("Reading README.md");
    expect(commandStep("cat src/auth/index.ts")).toBe("Reading auth/index.ts");
    expect(commandStep("head -50 /r/docs/setup.md")).toBe("Reading setup.md");
    expect(commandStep(`/bin/zsh -lc "rg -n 'login' src -g '*.tsx'"`)).toBe(
      "Searching for “login” in src",
    );
    expect(commandStep("grep -rn TODO .")).toBe("Searching for “TODO”");
    expect(commandStep("git grep -n useAuth")).toBe("Searching for “useAuth”");
    expect(commandStep("find . -name '*.swift'")).toBe("Looking for *.swift");
    expect(commandStep("ls -la apps/web")).toBe("Listing web");
    expect(commandStep("ls")).toBe("Looking through the files");
  });

  it("says what git, tests, builds and installs do", () => {
    expect(
      commandStep(
        "/usr/bin/git -C /private/tmp/mates-desk-qa.6eORPH/home/demo-repo status --short --branch",
      ),
    ).toBe("Checking the changes");
    expect(commandStep("/bin/zsh -lc 'cd /r && git log --oneline -5'")).toBe(
      "Checking the history",
    );
    expect(commandStep("git diff HEAD~1")).toBe("Checking the changes");
    expect(commandStep("git commit -m 'Run the tests'")).toBe("Committing the changes");
    expect(commandStep("git push -u origin HEAD")).toBe("Pushing the branch");
    expect(commandStep("git rebase main")).toBe("Running git rebase");
    expect(commandStep("gh pr list --json number")).toBe("Checking pull requests");
    expect(commandStep("cargo test")).toBe("Running the tests");
    expect(commandStep("bun run test -- src/a.test.ts")).toBe("Running the tests");
    expect(commandStep("npm run test:unit")).toBe("Running the tests");
    expect(commandStep("pnpm --filter=desktop test")).toBe("Running the desktop tests");
    expect(commandStep("cargo build --package=holobot-daemon")).toBe("Building holobot-daemon");
    expect(commandStep("npm run build")).toBe("Building the project");
    expect(commandStep("pnpm install")).toBe("Installing packages");
    expect(commandStep("mkdir -p tests")).toBe("Running mkdir tests");
  });

  it("names every other command by its program, never its full text", () => {
    expect(commandStep("curl -s https://www.apple.com/app-store/")).toBe("Fetching apple.com");
    expect(commandStep("FOO=1 python3 scripts/gen.py")).toBe("Running gen.py");
    expect(commandStep("python3 -c 'import json; print(1)'")).toBe("Running python3");
    expect(commandStep("/usr/bin/env node scripts/seed.js")).toBe("Running seed.js");
    expect(commandStep("npm run lint")).toBe("Running npm run lint");
    expect(commandStep("make deploy")).toBe("Running make deploy");
    expect(commandStep("rg --files | head")).toBe("Looking through the files");
    expect(commandStep("ls 2>/dev/null && cat a.txt")).toBe("Looking through the files");
    expect(commandStep("echo done")).toBe("Running echo");
    expect(commandStep("")).toBe("Running a command");
  });
});

describe("stepWords", () => {
  it("reads Claude's tool calls from their summarized input", () => {
    expect(stepWords(claude("Read", { file_path: "/repo/README.md" }))).toBe("Reading README.md");
    expect(stepWords(claude("Grep", { pattern: "(?i)login|signin", path: "src" }))).toBe(
      "Searching for “login or signin” in src",
    );
    expect(stepWords(claude("Glob", { pattern: "{README*,docs/**}" }))).toBe(
      "Looking for README*, docs/**",
    );
    expect(stepWords(claude("Edit", { file_path: "/repo/src/app/page.tsx" }))).toBe(
      "Editing app/page.tsx",
    );
    expect(stepWords(claude("WebSearch", { query: "habit apps" }))).toBe(
      "Searching the web for “habit apps”",
    );
    expect(stepWords(claude("WebFetch", { url: "https://www.apple.com/x" }))).toBe(
      "Reading apple.com",
    );
    expect(stepWords(claude("Task", { description: "Find the login form" }))).toBe(
      "Finding the login form",
    );
  });

  it("words a shell call by its description, else by its command", () => {
    expect(
      stepWords({ ...claude("Bash", { description: "Run the unit tests" }), command: "x" }),
    ).toBe("Running the unit tests");
    expect(stepWords({ toolName: "Bash", detail: "Bash: git status --short --branch" })).toBe(
      "Checking the changes",
    );
    expect(
      stepWords({
        itemType: "command_execution",
        rawCommand: "/bin/zsh -lc 'git diff --stat'",
      }),
    ).toBe("Checking the changes");
  });

  it("reads a cut summary's fields when its JSON is not whole", () => {
    expect(
      stepWords({ toolName: "Read", detail: 'Read: {"file_path":"/r/notes.md","lim...' }),
    ).toBe("Reading notes.md");
  });

  it("words Codex's file changes by the files they touch", () => {
    expect(stepWords({ itemType: "file_change", changedFiles: ["src/a.ts"] })).toBe("Editing a.ts");
    expect(stepWords({ itemType: "file_change", changedFiles: ["src/a.ts", "web/b.css"] })).toBe(
      "Editing a.ts and 1 other file",
    );
  });

  it("asks another mate by its name and quotes the brief", () => {
    const step = stepWords(
      claude("mcp__synara__synara_mate_delegate", {
        mateId: "mate-docs",
        brief: "Read the README and tell me whether add sums two numbers",
      }),
      { mate: (id) => (id === "mate-docs" ? "Docs QA" : null) },
    );
    expect(step).toBe("Asking Docs QA: “Read the README and tell me whether add…”");
    expect([...step!].length).toBeLessThanOrEqual(STEP_MAX);
    expect(stepWords(claude("mcp__synara__synara_mate_delegate", { brief: "Fix it" }))).toBe(
      "Handing off: “Fix it”",
    );
  });

  it("words Synara's own tools as what they do, failed or not", () => {
    const read = stepWords({
      toolName: "mcp__synara__synara_project_read_document",
      detail: "Synara couldn't handle project read document",
      toolStatus: "failed",
    } as StepSource);
    expect(read).toBe("Reading the project document");
    expect(stepWords({ toolName: "synara_mate_workspace" })).toBe("Checking the workspace");
    expect(stepWords({ toolName: "synara_mate_request_pr" })).toBe("Checking the pull request");
    expect(stepWords({ toolName: "synara_list_threads", mcpServer: "synara" })).toBe(
      "Checking the chats",
    );
    expect(stepWords(claude("mcp__github__list_pull_requests", {}))).toBe("Using github");
  });

  it("words Synara's project, task and mate tools", () => {
    const synara = (tool: string, input: unknown = {}) =>
      stepWords(claude(`mcp__synara__${tool}`, input), {
        mate: (id) => (id === "mate-docs" ? "Docs" : null),
      });
    expect(synara("synara_list_projects")).toBe("Checking the projects");
    expect(synara("synara_project_get_overview")).toBe("Checking the projects");
    expect(synara("synara_project_read_document", { name: "brief" })).toBe(
      "Reading the project document",
    );
    expect(synara("synara_project_list_tasks")).toBe("Checking the tasks");
    expect(synara("synara_hub_list_work")).toBe("Checking the tasks");
    expect(synara("synara_read_task")).toBe("Checking the tasks");
    expect(synara("synara_mate_delegate", { mateId: "mate-docs" })).toBe("Asking Docs");
    expect(synara("synara_project_library_add")).toBe("Adding to the project library");
  });

  it("reads an ACP agent's tool title as the tool when it sends no tool name", () => {
    expect(stepWords({ toolTitle: "synara_list_projects", detail: "{}" })).toBe(
      "Checking the projects",
    );
    // Grok's call as the work log keeps it: the title reworded, the identifier as its detail.
    expect(
      stepWords({
        itemType: "dynamic_tool_call",
        toolTitle: "Synara listed projects",
        detail: "synara_list_projects",
      }),
    ).toBe("Checking the projects");
    expect(stepWords({ toolTitle: "mcp__synara__synara_project_list_tasks" })).toBe(
      "Checking the tasks",
    );
    // A title that is a sentence is not a tool name.
    expect(stepWords({ toolTitle: "Read docs/providers.md" })).toBe("Working on it");
  });

  it("words any other Synara tool from its name, verb first", () => {
    const synara = (tool: string) => stepWords({ toolName: tool, mcpServer: "synara" });
    expect(synara("synara_set_thread_title")).toBe("Setting the thread title");
    expect(synara("synara_list_mcp_connectors")).toBe("Listing the MCP connectors");
    expect(synara("synara_unlink_thread_pull_request")).toBe("Unlinking the thread pull request");
    expect(synara("synara_find_tools")).toBe("Finding the tools");
    expect(synara("synara_request_secret")).toBe("Requesting the secret");
    expect(synara("synara_capabilities")).toBe("Checking the capabilities");
    expect(synara("synara_project_context")).toBe("Checking the project context");
    expect(stepWords({ toolName: "list_widgets" })).toBe("Listing the widgets");
    expect(stepWords({ toolName: "frobnicate" })).toBe("Working on it");
  });

  it("says nothing for bookkeeping tools", () => {
    expect(stepWords(claude("TodoWrite", { todos: [] }))).toBeNull();
    expect(stepWords({ toolName: "mcp__synara__synara_hub_update_progress" })).toBeNull();
  });

  it("never runs past the step length", () => {
    const step = stepWords(claude("Read", { file_path: `/r/${"a".repeat(120)}.ts` }));
    expect([...step!].length).toBeLessThanOrEqual(STEP_MAX);
    expect(step!.endsWith("…")).toBe(true);
  });
});
