// FILE: stepWords.ts
// Purpose: What a mate is doing, in a few plain words, from one tool step of its running turn
//          ("Reading README.md", "Checking the changes", "Searching for “login”", "Running the
//          tests", "Asking Docs QA: “Check the README”"): the typing row shows it under the dots
//          in place of the tool's command, path or JSON. Ported from HoloBot's step wording
//          (engine/core/src/agents/step.rs and step/shell.rs). Steps are English, like the app's
//          tool rows; what the model or the user wrote (a brief, a pattern) is quoted as written.
//          A failed call reads as what it tried, never as an error.
// Layer: Web domain logic (pure)
// Exports: STEP_MAX, StepSource, StepNames, stepWords, commandStep

import type { WorkLogEntry } from "../workLog";

/** Longest step, in characters. */
export const STEP_MAX = 60;

/** What a step is read from: a tool row of the work log. */
export type StepSource = Pick<
  WorkLogEntry,
  | "toolName"
  | "toolTitle"
  | "mcpServer"
  | "itemType"
  | "requestKind"
  | "command"
  | "rawCommand"
  | "detail"
  | "changedFiles"
  | "toolDetails"
  | "liveActivity"
>;

/** Names a step uses for the ids a tool takes. */
export interface StepNames {
  /** A mate's name by its id (null: not known). */
  readonly mate?: (mateId: string) => string | null;
}

/** Tools that are bookkeeping, not a step. */
const SILENT = new Set([
  "TodoWrite",
  "TaskCreate",
  "TaskUpdate",
  "TaskGet",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "ExitPlanMode",
  "ToolSearch",
  "StructuredOutput",
  "synara_hub_update_progress",
  "synara_update_plan",
]);

const FILES = "Looking through the files";

/** `text` cut to `max` characters; an ellipsis marks the cut. */
function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** `text` cut to `max` characters, at a word when one ends in its last third. */
function cutAtWord(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const kept = chars.slice(0, max - 1).join("");
  const space = kept.lastIndexOf(" ");
  const atWord =
    space >= 0 && Array.from(kept.slice(0, space)).length * 3 >= max * 2
      ? kept.slice(0, space).replace(/[,;:-]+$/u, "")
      : kept;
  return `${atWord.trimEnd()}…`;
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/u).find((line) => line.trim()) ?? "").trim();
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `{prefix}“{text}”`, the text's first line cut at a word so the whole fits STEP_MAX. */
function quoted(prefix: string, text: string): string {
  const room = Math.max(STEP_MAX - [...prefix].length - 2, 8);
  return `${prefix}“${cutAtWord(firstLine(text), room)}”`;
}

const GENERIC_FILES = new Set([
  "index",
  "mod",
  "main",
  "lib",
  "__init__",
  "page",
  "layout",
  "route",
  "types",
  "utils",
]);

/** A file's name, with its folder when the name alone says little (`auth/index.ts`). */
function fileName(path: string): string {
  const parts = path
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+$/u, "")
    .split("/")
    .filter((part) => part.length > 0);
  const last = parts.at(-1) ?? path.trim();
  const stem = (last.split(".")[0] ?? last).toLowerCase();
  const folder = parts.at(-2);
  return cut(folder && GENERIC_FILES.has(stem) ? `${folder}/${last}` : last, 40);
}

/** A folder as a few words: its last part, `~` for the home folder. */
function place(path: string): string {
  const trimmed = path.trim().replace(/\/+$/u, "");
  if (trimmed === "~" || /^\/(?:Users|home)\/[^/]+$/u.test(trimmed)) return "~";
  const last = trimmed.split("/").findLast((part) => part.length > 0) ?? trimmed;
  return cut(last, 30);
}

const isHere = (path: string) => ["", ".", "./"].includes(path.trim());

/** A search pattern as words: `(?i)streak|login` is `streak or login`. */
function readable(pattern: string): string {
  let text = firstLine(pattern);
  for (const flag of ["(?i)", "(?m)", "(?s)", "(?x)", "\\b", "^", "$"]) {
    text = text.split(flag).join("");
  }
  for (const gap of ["\\s+", "\\s*", ".*", ".+"]) text = text.split(gap).join(" ");
  const words = text.replaceAll("\\", "").replaceAll("|", " or ").split(/\s+/u).filter(Boolean);
  return words.length > 0 ? words.join(" ") : firstLine(pattern);
}

/** A glob's alternatives as a list: `{README*,docs/**}` is `README*, docs/**`. */
function alternatives(pattern: string): string {
  const inner = /^\{([^{}]*)\}$/u.exec(pattern)?.[1];
  return inner === undefined ? pattern : inner.split(",").join(", ");
}

/** Verbs agents start a description with, in the base form. */
const VERBS = new Set(
  (
    "add analyze answer apply ask build calculate capture check clean clone commit compare " +
    "compile confirm consider convert copy count create delete deploy describe determine diff " +
    "display download edit ensure examine execute explain explore export extract fetch figure " +
    "filter find fix focus follow format generate get give grep identify import inspect install " +
    "keep kill launch lint list load locate look make measure mention merge move note open " +
    "parse plan preview print pull push query read rebase record remove rename render reply " +
    "reset restart retrieve review run save scan search see set share show sort stage start " +
    "stop suggest summarize sync take tell test try update use validate verify view work write"
  ).split(" "),
);

const DOUBLED = new Set([
  "commit",
  "forget",
  "get",
  "grep",
  "plan",
  "put",
  "reset",
  "run",
  "scan",
  "set",
  "stop",
]);

/** `run` is `running`, `make` `making`, `list` `listing`. */
function gerund(verb: string): string {
  if (DOUBLED.has(verb)) return `${verb}${verb.at(-1)}ing`;
  if (verb.endsWith("e") && !/(?:ee|ye|oe)$/u.test(verb)) return `${verb.slice(0, -1)}ing`;
  return `${verb}ing`;
}

/** A description in the imperative (`List files in src`) as what is being done (`Listing
 * files in src`); one that does not start with a common verb is kept, capitalized. */
function progressive(text: string): string {
  const line = firstLine(text).replace(/\.+$/u, "");
  const space = line.indexOf(" ");
  const first = space < 0 ? line : line.slice(0, space);
  const rest = space < 0 ? "" : line.slice(space);
  const lower = first.toLowerCase();
  return capitalized(`${VERBS.has(lower) ? gerund(lower) : first}${rest}`);
}

/** Codex's file change: "Editing a.rs", "Editing a.rs and 1 other file". */
function editing(paths: readonly string[]): string {
  const names = [...new Set(paths.map(fileName).filter(Boolean))];
  const [first, ...rest] = names;
  if (!first) return "Editing a file";
  if (rest.length === 0) return `Editing ${first}`;
  return `Editing ${first} and ${rest.length} other ${rest.length === 1 ? "file" : "files"}`;
}

/** `Searching the web for “habit tracker apps”`. */
function searching(query: string): string {
  const words = query.trim().replace(/^"+|"+$/gu, "");
  if (!words) return "Searching the web";
  return `Searching the web for “${cut(words, STEP_MAX - "Searching the web for “”".length)}”`;
}

function host(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname ? parsed.hostname.replace(/^www\./u, "") : null;
  } catch {
    return null;
  }
}

/** `Reading apple.com`: the page's site. */
function fetching(url: string): string {
  const site = host(url);
  return site ? `Reading ${site}` : "Reading a web page";
}

// ── Shell commands ───────────────────────────────────────────────────

/** What separates commands; a pipe too (the first command is the step). */
const SEPARATORS = new Set(["&&", "||", ";", "|", "\n"]);

/** Shell words, quotes removed; separators are words of their own; redirections are dropped. */
function split(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  const push = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const chars = [...command];
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]!;
    if (char === "'") {
      started = true;
      index += 1;
      while (index < chars.length && chars[index] !== "'") word += chars[index++];
    } else if (char === '"') {
      started = true;
      index += 1;
      while (index < chars.length && chars[index] !== '"') {
        if (chars[index] === "\\" && index + 1 < chars.length) index += 1;
        word += chars[index++];
      }
    } else if (char === "\\") {
      if (index + 1 < chars.length) {
        started = true;
        word += chars[++index];
      }
    } else if (char === "&" || char === "|" || char === ";" || char === "\n") {
      push();
      let op = char;
      if ((char === "&" || char === "|") && chars[index + 1] === char) {
        op += char;
        index += 1;
      }
      if (op !== "&") words.push(op);
    } else if (char === ">" || char === "<") {
      // A redirection and its target are not arguments (`2>&1`, `> out.txt`).
      if (/^\d*$/u.test(word)) {
        word = "";
        started = false;
      } else {
        push();
      }
      while (index + 1 < chars.length && /[>& ]/u.test(chars[index + 1]!)) index += 1;
      while (index + 1 < chars.length && !/[\s;|&]/u.test(chars[index + 1]!)) index += 1;
    } else if (/\s/u.test(char)) {
      push();
    } else {
      started = true;
      word += char;
    }
  }
  push();
  return words;
}

/** A program by its name, without its folder (`/usr/bin/git` is `git`). */
function programName(word: string): string {
  return word.split("/").at(-1) ?? word;
}

/** `zsh -lc '<inner>'`: the inner command's words. */
function unwrapShell(words: readonly string[]): string[] {
  const program = words[0] ? programName(words[0]) : null;
  if (program === "sh" || program === "bash" || program === "zsh") {
    const at = words.findIndex((word) => word === "-c" || word === "-lc");
    const inner = at >= 0 ? words[at + 1] : undefined;
    if (inner !== undefined) return split(inner);
  }
  return [...words];
}

const isAssignment = (word: string) => /^[A-Za-z0-9_]+=/u.test(word);

const SETUP = new Set(["cd", "pushd", "export", "source", ".", "set", "true", ":", "echo"]);
const PREFIXES = new Set(["sudo", "env", "time", "command", "npx", "exec"]);

/** Commands without setup or prefixes such as sudo, env and npx. */
function commandSegments(words: readonly string[]): string[][] {
  const segments: string[][] = [[]];
  for (const word of words) {
    if (SEPARATORS.has(word)) segments.push([]);
    else segments.at(-1)!.push(word);
  }
  const commands: string[][] = [];
  for (const segment of segments) {
    let start = 0;
    while (
      start < segment.length &&
      (PREFIXES.has(programName(segment[start]!)) || isAssignment(segment[start]!))
    ) {
      start += 1;
    }
    const rest = segment.slice(start);
    if (rest[0] !== undefined && !SETUP.has(rest[0])) commands.push(rest);
  }
  return commands;
}

/** Grep and ripgrep options followed by a value. */
const TAKES_VALUE = new Set([
  "-g",
  "--glob",
  "-t",
  "--type",
  "-T",
  "--type-not",
  "-A",
  "-B",
  "-C",
  "-m",
  "--max-count",
  "-f",
  "--file",
  "--include",
  "--exclude",
  "--max-depth",
  "-d",
]);

/** `Searching for “login” in src` from grep-like arguments (flags, the pattern, then paths). */
function searchingIn(args: readonly string[]): string {
  let pattern: string | null = null;
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-e" || arg === "--regexp") {
      pattern ??= args[index + 1] ?? null;
      index += 1;
    } else if (TAKES_VALUE.has(arg)) {
      index += 1;
    } else if (!arg.startsWith("-")) {
      if (pattern === null) pattern = arg;
      else rest.push(arg);
    }
  }
  if (!pattern) return "Searching the files";
  const found = `Searching for “${cut(pattern, 32)}”`;
  const dir = rest[0];
  return dir && !isHere(dir) ? `${found} in ${place(dir)}` : found;
}

const operands = (args: readonly string[]) => args.filter((arg) => !arg.startsWith("-"));

const after = (args: readonly string[], word: string) => {
  const at = args.indexOf(word);
  return at < 0 ? [] : args.slice(at + 1);
};

/** A file or folder, not a line range (`1,80p`) or a number. */
const looksLikePath = (arg: string) => arg.length > 0 && !/^[\d,.;p$]+$/u.test(arg);

function git(args: readonly string[]): string {
  // The subcommand: not `-C <dir>` or `-c <key=value>` in front of it.
  const sub =
    args.find(
      (arg, at) => !arg.startsWith("-") && (at === 0 || !["-C", "-c"].includes(args[at - 1]!)),
    ) ?? "";
  switch (sub) {
    case "status":
    case "diff":
      return "Checking the changes";
    case "log":
    case "show":
    case "blame":
    case "reflog":
      return "Checking the history";
    case "branch":
    case "worktree":
      return "Checking the branches";
    case "add":
      return "Staging the changes";
    case "commit":
      return "Committing the changes";
    case "push":
      return "Pushing the branch";
    case "":
      return "Running git";
    default:
      return cut(`Running git ${sub}`, 40);
  }
}

const TEST_RUNNERS = new Set(["pytest", "vitest", "jest", "mocha", "phpunit", "rspec"]);
const ON_FILES = new Set(["mkdir", "touch", "rm", "cp", "mv", "ln", "chmod", "open", "printf"]);

function isTest(program: string, args: readonly string[]): boolean {
  return (
    TEST_RUNNERS.has(program) ||
    (!ON_FILES.has(program) &&
      args.some(
        (arg) =>
          arg === "test" ||
          arg === "tests" ||
          arg === "nextest" ||
          TEST_RUNNERS.has(arg) ||
          arg.startsWith("test:"),
      ))
  );
}

function isBuild(program: string, args: readonly string[]): boolean {
  const build = args.some((arg) => arg === "build" || arg.startsWith("build:"));
  if (program === "tsc") return true;
  if (["cargo", "swift", "go", "make", "xcodebuild", "vite"].includes(program)) {
    return build || args.includes("check");
  }
  return ["npm", "pnpm", "yarn", "bun"].includes(program) && build;
}

const TARGET_FLAGS: Readonly<Record<string, readonly string[]>> = {
  cargo: ["-p", "--package"],
  swift: ["--package-path"],
  xcodebuild: ["-scheme"],
  pnpm: ["--filter", "-F"],
};

/** What a test or build run is for, when it names it (a package, a scheme, a filter). */
function target(program: string, args: readonly string[]): string | null {
  const flags = TARGET_FLAGS[program];
  if (!flags) return null;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    const eq = arg.indexOf("=");
    const value =
      eq > 0 && flags.includes(arg.slice(0, eq))
        ? arg.slice(eq + 1)
        : flags.includes(arg)
          ? args[at + 1]
          : undefined;
    if (value === undefined) continue;
    const name = place(value);
    if (name && !name.startsWith("-")) return cut(name, 30);
  }
  return null;
}

/** The step for a shell `command` ("Reading README.md", "Running the tests"). */
export function commandStep(command: string): string {
  // Claude announces Bash with an empty input before streaming the command.
  const text = command.replace(/^Bash:\s*/u, "").trim();
  if (text.startsWith("{")) return "Preparing a command";
  const words = unwrapShell(split(text));
  const [main, ...rest] = commandSegments(words);
  if (!main) {
    const first = words.find((word) => !SEPARATORS.has(word));
    return first ? `Running ${cut(programName(first), 30)}` : "Running a command";
  }
  const program = programName(main[0]!);
  const args = main.slice(1);
  const ops = operands(args);
  const has = (word: string) => args.includes(word);
  // A single call can cover both inspection and testing. Describe its scope without
  // implying that a later conditional command has already started or succeeded.
  if (program === "cat" || program === "bat") {
    if (
      rest.some(([cmd, ...params]) => {
        if (!cmd) return false;
        const runner = programName(cmd);
        return (
          TEST_RUNNERS.has(runner) ||
          (["npm", "pnpm", "bun", "yarn"].includes(runner) && isTest(runner, params))
        );
      })
    ) {
      return "Checking files and tests";
    }
    const files = ops.filter(looksLikePath);
    if (files.length === 2)
      return cut(`Reading ${fileName(files[0]!)} and ${fileName(files[1]!)}`, STEP_MAX);
    if (files.length > 2) return `Reading ${files.length} files`;
  }
  switch (program) {
    case "cat":
    case "bat":
    case "less":
    case "more":
    case "head":
    case "tail":
    case "nl":
    case "wc": {
      const file = ops.findLast(looksLikePath);
      return file ? `Reading ${fileName(file)}` : "Reading a file";
    }
    case "sed":
    case "awk": {
      if (has("-i")) {
        const file = ops.at(-1);
        return file ? `Editing ${fileName(file)}` : "Editing a file";
      }
      // The script comes first, the files after it.
      const file = ops.slice(1).at(-1);
      return file ? `Reading ${fileName(file)}` : "Reading a file";
    }
    case "rg":
      return has("--files") ? FILES : searchingIn(args);
    case "grep":
    case "egrep":
    case "ag":
    case "ack":
      return searchingIn(args);
    case "ls":
    case "tree":
    case "eza":
    case "exa": {
      const dir = ops[0];
      return dir && !isHere(dir) ? `Listing ${place(dir)}` : FILES;
    }
    case "find":
    case "fd": {
      const at = args.findIndex((arg) => ["-name", "-iname", "-path"].includes(arg));
      const pattern = program === "fd" ? ops[0] : at >= 0 ? args[at + 1] : undefined;
      return pattern ? `Looking for ${cut(pattern, 40)}` : FILES;
    }
    case "pwd":
      return FILES;
    case "git":
      return has("grep") ? searchingIn(after(args, "grep")) : git(args);
    case "gh":
      switch (ops[0]) {
        case "pr":
          return "Checking pull requests";
        case "issue":
          return "Checking issues";
        case "run":
        case "workflow":
          return "Checking CI runs";
        case "release":
          return "Checking releases";
        default:
          return "Checking GitHub";
      }
    case "curl":
    case "wget":
    case "http": {
      const site = args.map(host).find((value) => value !== null);
      return site ? `Fetching ${site}` : "Fetching a web page";
    }
    default:
      break;
  }
  if (isTest(program, args)) {
    const name = target(program, args);
    return name ? `Running the ${name} tests` : "Running the tests";
  }
  if (isBuild(program, args)) {
    const name = target(program, args);
    return name ? `Building ${name}` : "Building the project";
  }
  const packageManager = ["npm", "pnpm", "yarn", "bun"].includes(program);
  if (packageManager && (has("install") || has("i") || has("add"))) return "Installing packages";
  if (["pip", "pip3", "brew", "uv"].includes(program) && has("install")) {
    return "Installing packages";
  }
  if (packageManager && ops[0] === "run") {
    return ops[1] ? cut(`Running ${program} run ${ops[1]}`, 40) : `Running ${program} run`;
  }
  if (["python", "python3", "node", "ruby", "bash", "sh", "zsh", "deno", "tsx"].includes(program)) {
    const module = after(args, "-m")[0];
    if (module) return `Running ${cut(module, 30)}`;
    if (has("-c") || has("-e")) return `Running ${program}`;
    return ops[0] ? `Running ${fileName(ops[0])}` : `Running ${program}`;
  }
  if (program === "apply_patch" || program === "applypatch") return "Applying a patch";
  const first = ops[0];
  return first && !/[/.]/u.test(first)
    ? cut(`Running ${program} ${first}`, 40)
    : `Running ${cut(program, 30)}`;
}

// ── Tool calls ───────────────────────────────────────────────────────

type Fields = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The call's input: the JSON the provider summarized it as (`Read: {"file_path":…}`), or the
 * string fields of one that was cut. */
function inputFields(detail: string | undefined, toolName: string): Fields {
  const text = detail?.trim();
  if (!text) return {};
  const body = toolName && text.startsWith(`${toolName}:`) ? text.slice(toolName.length + 1) : text;
  const json = body.trim();
  if (!json.startsWith("{")) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : {};
  } catch {
    const fields: Record<string, string> = {};
    for (const match of json.matchAll(/"([A-Za-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/gu)) {
      const [, key, value] = match;
      if (!key || value === undefined || key in fields) continue;
      try {
        fields[key] = JSON.parse(`"${value}"`) as string;
      } catch {
        fields[key] = value;
      }
    }
    return fields;
  }
}

/** A non-blank string field. */
function field(fields: Fields, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/** A tool's own identifier (`synara_list_projects`, `mcp__synara__read`), not a sentence. */
const TOOL_IDENTIFIER = /^[A-Za-z][\w-]*$/u;

/** `text` when it is a tool identifier with a word break (`synara_list_projects`). */
function identifier(text: string | undefined): string {
  const trimmed = text?.trim() ?? "";
  return TOOL_IDENTIFIER.test(trimmed) && /[_]/u.test(trimmed) ? trimmed : "";
}

/**
 * The tool and the MCP server it came from (`mcp__synara__synara_read_thread`). An ACP agent
 * (Grok) may send no tool name, only a title that is the tool's identifier: the row keeps it as
 * its detail (its title is reworded, "Synara listed projects"), so either names the tool.
 */
function toolParts(source: StepSource): { readonly server: string | null; readonly tool: string } {
  const name = source.toolName?.trim() || identifier(source.toolTitle) || identifier(source.detail);
  const parts = name.split("__");
  if (parts[0] === "mcp" && parts.length >= 3) {
    return { server: parts[1] ?? null, tool: parts.slice(2).join("__") };
  }
  return { server: source.mcpServer ?? null, tool: name };
}

/** One of Synara's own tools, in the words of what it does for the user. */
function synaraStep(tool: string, input: Fields, names: StepNames): string {
  const name = tool.replace(/^synara_/u, "");
  if (name === "mate_workspace") return "Checking the workspace";
  if (name === "mate_request_pr") return "Checking the pull request";
  if (name === "mate_delegate") {
    const mateId = field(input, "mateId", "mate_id");
    const mate = mateId ? (names.mate?.(mateId) ?? null) : null;
    const brief = field(input, "brief");
    if (mate && brief) return quoted(`Asking ${mate}: `, brief);
    if (mate) return `Asking ${mate}`;
    if (brief) return quoted("Handing off: ", brief);
    return "Handing it to a mate";
  }
  if (name === "mate_propose" || name === "mate_suggest") return "Drafting a new mate";
  if (name === "mates_list" || name === "mate_delegations") return "Checking your mates";
  if (name === "mate_add_project" || name === "project_link_repository") return "Adding a project";
  if (/^(?:create_threads?|create_task|fs_create_thread)$/u.test(name)) {
    const title = field(input, "title");
    return title ? quoted("Starting ", title) : "Starting a task";
  }
  if (name === "wait_for_threads") return "Waiting for the tasks";
  if (/^(?:interrupt_thread|hub_cancel_work)$/u.test(name)) return "Stopping a task";
  if (name === "send_message") return "Following up on a task";
  if (/^(?:hub_list_work|project_list_tasks|read_task|wait_for_task)$/u.test(name)) {
    return "Checking the tasks";
  }
  if (/^(?:list_threads|fs_list_threads|project_list_threads)$/u.test(name)) {
    return "Checking the chats";
  }
  if (name.startsWith("read_thread") || name === "diagnose_thread") return "Reading a chat";
  if (name === "project_read_document") return "Reading the project document";
  if (name === "project_library_add") return "Adding to the project library";
  if (name === "project_library_list") return "Checking the project library";
  if (name === "project_report_result") return "Reporting the result";
  if (/^(?:project_write_document|project_remember|project_forget)$/u.test(name)) {
    return "Adding to the project's notes";
  }
  if (/^(?:project_get_overview|list_projects|list_allowed_projects)$/u.test(name)) {
    return "Checking the projects";
  }
  if (name === "create_automation" || name === "update_automation") return "Setting up a watch";
  if (name.includes("automation")) return "Checking the watches";
  if (name.startsWith("browser") || name.includes("_browser")) return "Using the browser";
  if (name.startsWith("computer")) return "Using the computer";
  if (name.includes("canvas") || name.includes("design")) return "Working on the canvas";
  if (name.includes("kanban") || name.includes("todo")) return "Updating the board";
  return nameStep(name) ?? `Checking the ${nameWords(name.split("_"))}`;
}

/** Words of a tool name as they read in a sentence: `mcp` is `MCP`, `pr` is `PR`. */
const NAME_WORDS: Readonly<Record<string, string>> = { mcp: "MCP", pr: "PR", ui: "UI", url: "URL" };

function nameWords(words: readonly string[]): string {
  return words.map((word) => (Object.hasOwn(NAME_WORDS, word) ? NAME_WORDS[word] : word)).join(" ");
}

/** Verbs tool names start with besides the ones descriptions do (VERBS). */
const NAME_VERBS = new Set(
  "call cancel duplicate forget link post put remember report request unlink wait".split(" "),
);

/**
 * A tool named verb first, in plain words: `read_kanban_board` is "Reading the kanban board",
 * `set_thread_title` "Setting the thread title". Null when the name does not start with a verb.
 */
function nameStep(tool: string): string | null {
  const [verb, ...rest] = tool.toLowerCase().match(/[a-z0-9]+/gu) ?? [];
  if (!verb || !(VERBS.has(verb) || NAME_VERBS.has(verb))) return null;
  const doing = capitalized(gerund(verb));
  return rest.length > 0 ? `${doing} the ${nameWords(rest)}` : doing;
}

const READ_TOOLS = new Set(["Read", "read_file", "NotebookRead"]);
const SHELL_TOOLS = new Set(["Bash", "command", "shell", "BashOutput"]);
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "NotebookEdit", "file_change"]);

function toolStep(source: StepSource, names: StepNames): string | null {
  const { server, tool } = toolParts(source);
  if (SILENT.has(tool)) return null;
  const input = inputFields(source.detail, source.toolName?.trim() ?? "");
  const inspection = source.liveActivity?.inspection;
  if (READ_TOOLS.has(tool) || inspection?.kind === "read" || source.requestKind === "file-read") {
    const path = field(input, "file_path", "notebook_path", "path") ?? source.changedFiles?.[0];
    return path ? `Reading ${fileName(path)}` : "Reading a file";
  }
  if (tool === "Grep" || tool === "grep" || inspection?.kind === "search") {
    const pattern =
      field(input, "pattern") ?? (inspection?.kind === "search" ? inspection.pattern : null);
    if (!pattern) return FILES;
    const found = `Searching for “${cut(readable(pattern), 32)}”`;
    const path = field(input, "path");
    const glob = field(input, "glob");
    if (path && !isHere(path)) return `${found} in ${place(path)}`;
    return glob ? `${found} in ${cut(glob, 20)}` : found;
  }
  if (tool === "Glob" || tool === "glob") {
    const pattern = field(input, "pattern");
    if (!pattern) return FILES;
    const path = field(input, "path");
    return path && !isHere(path)
      ? `Looking for ${cut(alternatives(pattern), 30)} in ${place(path)}`
      : `Looking for ${cut(alternatives(pattern), 40)}`;
  }
  if (tool === "LS" || tool === "list_dir") {
    const path = field(input, "path");
    return path && !isHere(path) ? `Listing ${place(path)}` : FILES;
  }
  const command =
    source.rawCommand?.trim() ||
    source.command?.trim() ||
    source.toolDetails?.command?.trim() ||
    field(input, "command", "cmd");
  if (
    SHELL_TOOLS.has(tool) ||
    source.itemType === "command_execution" ||
    source.requestKind === "command"
  ) {
    const description = field(input, "description");
    if (description) return progressive(description);
    if (command) return commandStep(command);
    const said = source.detail?.trim();
    return said && tool && said.startsWith(`${tool}: `)
      ? commandStep(said.slice(tool.length + 2))
      : "Running a command";
  }
  if (EDIT_TOOLS.has(tool) || source.itemType === "file_change") {
    const path = field(input, "file_path", "notebook_path");
    if (path) return `Editing ${fileName(path)}`;
    return editing(source.changedFiles ?? source.toolDetails?.files ?? []);
  }
  if (tool === "Write") {
    const path = field(input, "file_path");
    return path ? `Writing ${fileName(path)}` : "Writing a file";
  }
  if (tool === "WebSearch" || tool === "web_search" || source.itemType === "web_search") {
    return searching(field(input, "query") ?? "");
  }
  if (tool === "WebFetch" || tool === "web_fetch") return fetching(field(input, "url") ?? "");
  if (tool === "Task" || tool === "Agent" || source.itemType === "collab_agent_tool_call") {
    const description = field(input, "description");
    return description ? progressive(description) : "Looking into it";
  }
  if (tool === "AskUserQuestion") return "Asking you a question";
  if (source.itemType === "image_view") return "Looking at an image";
  if (source.itemType === "image_generation") return "Making an image";
  if (server === "synara" || tool.startsWith("synara_")) return synaraStep(tool, input, names);
  if (server) return `Using ${cut(server, 30)}`;
  if (command) return commandStep(command);
  return (TOOL_IDENTIFIER.test(tool) ? nameStep(tool) : null) ?? "Working on it";
}

/**
 * What a tool step is doing, in plain words cut at STEP_MAX characters, or null when it is
 * bookkeeping (a checklist update, a tool search) and says nothing new.
 */
export function stepWords(source: StepSource, names: StepNames = {}): string | null {
  const step = toolStep(source, names);
  return step ? cut(step, STEP_MAX) : null;
}
