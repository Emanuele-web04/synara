import { pluralize } from "~/i18n/pluralize";
import { t } from "~/i18n";
import { isFileChangeWorkLogEntry, type WorkLogEntry } from "../../session-logic";
import { extractToolArgumentField } from "../../lib/toolArgumentSummary";
import {
  deriveCommandReadTargets,
  deriveReadableCommandDisplay,
  extractWebFetchUrl,
  humanizeMcpToolPair,
  isCodeModeToolName,
  isFastContextToolCall,
  resolveCommandVisualKind,
} from "../../lib/toolCallLabel";
import { isReasoningUpdateWorkEntry } from "./agentActivity.logic";

export const MIN_COLLAPSIBLE_TOOL_GROUP_SIZE = 2;

export function workEntryRowCount(entry: WorkLogEntry): number {
  return isFileChangeWorkLogEntry(entry) ? Math.max(1, entry.changedFiles?.length ?? 0) : 1;
}

export function multiFileEditLabel(entry: WorkLogEntry, translate: typeof t = t): string | null {
  const rowCount = workEntryRowCount(entry);
  return rowCount > 1
    ? capitalizeFirst(summaryPartPhrase("edit", rowCount, true, translate))
    : null;
}

export type ToolCallSummaryCategory =
  | "read"
  | "edit"
  | "search"
  | "fast-context"
  | "web-search"
  | "command"
  | "fetch"
  | "agent"
  | "background"
  | "tool"
  | "other";

export interface ToolCallGroupSummaryPart {
  category: ToolCallSummaryCategory;
  count: number;
  name?: string;
}

export interface ToolCallGroupSummary {
  label: string;
  parts: ReadonlyArray<ToolCallGroupSummaryPart>;
  failedCount: number;
  failedLabel: string | null;
  runningCount: number;
  runningLabel: string | null;
  entryCount: number;
  iconCategory: ToolCallSummaryCategory | "mixed";
  iconEntry: WorkLogEntry;
}

export function isSummarizableToolCallEntry(entry: WorkLogEntry): boolean {
  return (
    (entry.tone === "tool" ||
      (entry.tone === "error" &&
        entry.toolStatus === "failed" &&
        entry.activityKind?.startsWith("tool.") === true)) &&
    !(entry.toolCallId && isReasoningUpdateWorkEntry(entry)) &&
    !entry.synaraThreadCreation &&
    !entry.automation &&
    !entry.connectorProposalId &&
    !entry.swarmId &&
    !entry.subagentAction &&
    (entry.subagents?.length ?? 0) === 0
  );
}

const READ_VERBS = new Set(["Read", "Reading"]);
const SEARCH_VERBS = new Set(["Searched", "Searching", "Found", "Finding"]);
export const READ_TOOL_NAMES = new Set([
  "read",
  "reading",
  "readfile",
  "readfiles",
  "readtextfile",
  "view",
  "viewfile",
  "viewtextfile",
  "hashlineread",
]);
export const SEARCH_TOOL_NAMES = new Set([
  "grep",
  "glob",
  "search",
  "searching",
  "searched",
  "find",
  "finding",
  "found",
  "findfiles",
  "searchfiles",
  "searchtool",
  "hashlinegrep",
]);

function normalizedToolName(entry: WorkLogEntry): string {
  // toolName wins; the title's first word is the fallback for ACP calls that arrive with only a `kind` and no native name.
  const title = entry.command || entry.rawCommand ? undefined : entry.toolTitle;
  const name = entry.toolName ?? title?.trim().split(/\s+/, 1)[0] ?? "";
  return name.toLowerCase().replace(/[^a-z]/g, "");
}

function classifyCommandVerb(verb: string): ToolCallSummaryCategory {
  if (READ_VERBS.has(verb)) return "read";
  if (SEARCH_VERBS.has(verb)) return "search";
  return "command";
}

function isCodeModeToolEntry(entry: WorkLogEntry): boolean {
  return isCodeModeToolName(normalizedToolName(entry));
}

function nestedToolToken(tool: string): string {
  const bare = tool.includes(".")
    ? tool.slice(tool.lastIndexOf(".") + 1)
    : tool.includes("__")
      ? tool.slice(tool.lastIndexOf("__") + 2)
      : tool;
  return bare.toLowerCase().replace(/[^a-z]/g, "");
}

function classifyNestedToolCall(tool: string): ToolCallSummaryCategory {
  const normalized = tool.toLowerCase().replace(/[^a-z]/g, "");
  const bare = nestedToolToken(tool);
  if (normalized.includes("websearch") || bare === "websearch") return "web-search";
  if (normalized.includes("search") || SEARCH_TOOL_NAMES.has(bare)) return "search";
  if (READ_TOOL_NAMES.has(bare)) return "read";
  if (normalized.includes("fetch") || normalized.includes("url")) return "fetch";
  return "tool";
}

function nestedToolCallCategory(
  entry: WorkLogEntry,
): { category: ToolCallSummaryCategory; name?: string } | null {
  const call = entry.nestedToolCalls?.[0];
  if (!call || !isCodeModeToolEntry(entry)) {
    return null;
  }
  const category = classifyNestedToolCall(call.tool);
  return {
    category,
    ...(category === "tool" ? { name: humanizeMcpToolPair(call.tool) ?? call.tool } : {}),
  };
}

export function classifyToolCallSummaryCategory(entry: WorkLogEntry): ToolCallSummaryCategory {
  if (entry.backgroundTask) {
    return "background";
  }
  if (isFileChangeWorkLogEntry(entry)) {
    return "edit";
  }
  if (
    isFastContextToolCall({
      toolName: entry.toolName,
      title: entry.toolTitle,
      fallbackLabel: entry.label,
    })
  ) {
    return "fast-context";
  }
  const nested = nestedToolCallCategory(entry);
  if (nested) {
    const calls = entry.nestedToolCalls ?? [];
    const categories = new Set(calls.map((call) => classifyNestedToolCall(call.tool)));
    return categories.size === 1 ? nested.category : "tool";
  }
  const toolName = normalizedToolName(entry);
  if (entry.requestKind === "file-read" || READ_TOOL_NAMES.has(toolName)) {
    return "read";
  }
  // Some agents report native grep/find as a web_search item, so a code-search name wins.
  if (
    toolName === "websearch" ||
    (entry.itemType === "web_search" && !SEARCH_TOOL_NAMES.has(toolName))
  ) {
    return "web-search";
  }
  if (entry.itemType === "web_search" || SEARCH_TOOL_NAMES.has(toolName)) {
    return "search";
  }
  if (extractWebFetchUrl(entry)) {
    return "fetch";
  }
  if (entry.requestKind === "tool") {
    return "tool";
  }
  const command = entry.command ?? entry.rawCommand;
  if (entry.itemType === "command_execution" || entry.requestKind === "command" || command) {
    if (command) {
      const kind = resolveCommandVisualKind(command);
      return kind === "read" ? "read" : kind === "search" ? "search" : "command";
    }
    const titleVerb = entry.toolTitle?.trim().split(/\s+/, 1)[0] ?? "";
    return classifyCommandVerb(titleVerb);
  }
  if (entry.itemType === "collab_agent_tool_call") {
    return "agent";
  }
  if (entry.itemType === "mcp_tool_call" || entry.itemType === "dynamic_tool_call") {
    return "tool";
  }
  if (entry.toolName) {
    return "tool";
  }
  return "other";
}

function entryFileKeys(entry: WorkLogEntry): ReadonlyArray<string> {
  if (entry.changedFiles && entry.changedFiles.length > 0) {
    return entry.changedFiles;
  }
  const detailFiles = entry.toolDetails?.files;
  if (detailFiles && detailFiles.length > 0) {
    return detailFiles;
  }
  const command = entry.command ?? entry.rawCommand;
  if (command) {
    const readTargets = deriveCommandReadTargets(command);
    if (readTargets) {
      return readTargets;
    }
    const target = deriveReadableCommandDisplay(command).target.trim();
    if (target.length > 0) {
      return [target];
    }
  }
  const argumentPath = entry.detail
    ? extractToolArgumentField(entry.detail, ["file_path", "filePath", "path"], {
        fallbackScan: "whenUnparsed",
      })
    : null;
  if (argumentPath) {
    return [argumentPath];
  }
  if (entry.preview?.trim()) {
    return [entry.preview.trim()];
  }
  return [];
}

const MAX_NAMED_SUMMARY_PARTS = 5;
const NAMED_PARTS_BEFORE_OVERFLOW = 4;

function countPhrase(count: number, noun: string): string {
  return `${count} ${pluralize(count, noun)}`;
}

function searchPhrase(count: number, translate: typeof t): string {
  if (count === 1) return translate("chat:searchedOnce");
  if (count === 2) return translate("chat:searchedTwice");
  return translate("chat:searchedTimes", { value0: count });
}

function webSearchPhrase(count: number, translate: typeof t): string {
  if (count === 1) return translate("chat:searchedTheWebOnce");
  if (count === 2) return translate("chat:searchedTheWebTwice");
  return translate("chat:searchedTheWebTimes", { value0: count });
}

function fastContextSearchPhrase(count: number, translate: typeof t): string {
  if (count === 1) return translate("chat:searchedFastContextOnce");
  if (count === 2) return translate("chat:searchedFastContextTwice");
  return translate("chat:searchedFastContextTimes", { value0: count });
}

// Lowercase verb phrase; the label capitalizes only its first part.
function summaryPartPhrase(
  category: ToolCallSummaryCategory,
  count: number,
  isSolePart: boolean,
  translate: typeof t,
  name?: string,
): string {
  switch (category) {
    case "read":
      return translate("chat:read", { value0: countPhrase(count, "file") });
    case "edit":
      return translate("chat:edited", { value0: countPhrase(count, "file") });
    case "search":
      return searchPhrase(count, translate);
    case "fast-context":
      return fastContextSearchPhrase(count, translate);
    case "web-search":
      return webSearchPhrase(count, translate);
    case "command":
      return translate("chat:ran2", { value0: countPhrase(count, "command") });
    case "fetch":
      return translate("chat:fetched", { value0: countPhrase(count, "page") });
    case "agent":
      return translate("chat:ranAgent", {
        value0: count,
        value1: pluralize(count, "task"),
      });
    case "background":
      return translate("chat:inBackground", { count });
    case "tool":
      return translate("chat:used", {
        value0: name
          ? `${name}${count > 1 ? ` (${countPhrase(count, "call")})` : ""}`
          : countPhrase(count, "tool"),
      });
    case "other":
      return isSolePart
        ? translate("chat:ranTool", {
            value0: count,
            value1: pluralize(count, "call"),
          })
        : translate("chat:other2", {
            value0: count,
            value1: pluralize(count, "action"),
          });
  }
}

function capitalizeFirst(value: string): string {
  return value.length === 0 ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function joinSummaryParts(
  parts: ReadonlyArray<ToolCallGroupSummaryPart>,
  translate: typeof t,
): string {
  const named =
    parts.length > MAX_NAMED_SUMMARY_PARTS ? parts.slice(0, NAMED_PARTS_BEFORE_OVERFLOW) : parts;
  const overflowCount = parts.slice(named.length).reduce((total, part) => total + part.count, 0);
  const phrases = named.map((part) =>
    summaryPartPhrase(part.category, part.count, parts.length === 1, translate, part.name),
  );
  if (overflowCount > 0) {
    phrases.push(
      translate("chat:other2", {
        value0: overflowCount,
        value1: pluralize(overflowCount, "action"),
      }),
    );
  }
  return capitalizeFirst(phrases.join(", "));
}

export function summarizeToolCallGroup(
  entries: ReadonlyArray<WorkLogEntry>,
  translate: typeof t = t,
): ToolCallGroupSummary | null {
  const summarizable = entries.filter(isSummarizableToolCallEntry);
  const rowCount = summarizable.reduce((total, entry) => total + workEntryRowCount(entry), 0);
  if (rowCount < MIN_COLLAPSIBLE_TOOL_GROUP_SIZE) {
    return null;
  }

  const buckets = new Map<
    string,
    {
      category: ToolCallSummaryCategory;
      name?: string;
      count: number;
      files?: Set<string>;
    }
  >();
  let runningCount = 0;
  let failedCount = 0;

  const addSummaryCall = (
    category: ToolCallSummaryCategory,
    name?: string,
    fileKeys?: ReadonlyArray<string>,
  ) => {
    const key = `${category}\u001f${name ?? ""}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { category, ...(name ? { name } : {}), count: 0 };
      buckets.set(key, bucket);
    }
    if ((category === "edit" || category === "read") && fileKeys && fileKeys.length > 0) {
      bucket.files ??= new Set();
      for (const fileKey of fileKeys) {
        bucket.files.add(fileKey);
      }
      return;
    }
    bucket.count += 1;
  };

  for (const entry of summarizable) {
    if (entry.toolStatus === "running") {
      runningCount += 1;
    }
    if (entry.toolStatus === "failed" || entry.backgroundTask?.status === "failed") {
      failedCount += 1;
    }
    const nestedCalls = entry.nestedToolCalls ?? [];
    if (isCodeModeToolEntry(entry) && nestedCalls.length > 0) {
      for (const call of nestedCalls) {
        const category = classifyNestedToolCall(call.tool);
        const name =
          category === "tool" ? (humanizeMcpToolPair(call.tool) ?? call.tool) : undefined;
        addSummaryCall(category, name);
      }
      continue;
    }
    const category = classifyToolCallSummaryCategory(entry);
    addSummaryCall(
      category,
      undefined,
      category === "edit" || category === "read" ? entryFileKeys(entry) : undefined,
    );
  }

  const parts = [...buckets.values()]
    .map((bucket) => ({
      category: bucket.category,
      ...(bucket.name ? { name: bucket.name } : {}),
      count: bucket.count + (bucket.files?.size ?? 0),
    }))
    .filter((part) => part.count > 0)
    .toSorted(
      (left, right) => Number(left.category === "other") - Number(right.category === "other"),
    );
  const iconCategories = new Set(parts.map((part) => part.category));

  return {
    label: joinSummaryParts(parts, translate),
    parts,
    failedCount,
    failedLabel:
      failedCount > 0
        ? translate("chat:failed", { value0: failedCount, count: failedCount })
        : null,
    runningCount,
    runningLabel:
      runningCount > 0
        ? translate("chat:toolsRunning", { value0: runningCount, count: runningCount })
        : null,
    entryCount: summarizable.length,
    iconCategory: iconCategories.size === 1 ? parts[0]!.category : "mixed",
    iconEntry: summarizable[0]!,
  };
}
