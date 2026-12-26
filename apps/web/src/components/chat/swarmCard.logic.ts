import {
  isSwarmTaskTerminal,
  type ModelSelection,
  PROVIDER_DISPLAY_NAMES,
  type Swarm,
  type SwarmTask,
  type ThreadId,
} from "@synara/contracts";
import { modelSelectionDisplayName } from "@synara/shared/model";

import { basenameOfPath } from "~/file-icons";
import type { t } from "~/i18n";
import { deriveReadableCommandDisplay, deriveSynaraMcpToolTitle } from "~/lib/toolCallLabel";

import { isFileChangeWorkLogEntry, type WorkLogEntry } from "../../workLog";
import {
  formatAgentActivityEntryPreview,
  formatAgentActivityEntryTitle,
} from "./agentActivity.logic";

const SWARM_REFRESH_MS = 2_000;

/** A finished or dismissed swarm never changes again; a paused one can be resumed from the chat. */
export function swarmRefetchInterval(swarm: Swarm | null | undefined): number | false {
  return swarm && ["proposed", "running", "paused"].includes(swarm.status)
    ? SWARM_REFRESH_MS
    : false;
}

export function swarmAgentLabel(target: ModelSelection): string {
  return `${PROVIDER_DISPLAY_NAMES[target.provider]}, ${modelSelectionDisplayName(target)}`;
}

export interface SwarmTeam {
  readonly key: string;
  readonly name: string;
  /** Null when the row is already named after its model. */
  readonly model: string | null;
  readonly target: ModelSelection;
  readonly total: number;
  readonly done: number;
  readonly waiting: number;
  readonly failed: number;
}

export function swarmTeams(tasks: readonly SwarmTask[]): SwarmTeam[] {
  const groups = new Map<string, SwarmTask[]>();
  for (const task of tasks) {
    const { provider, instanceId, model } = task.target;
    const key = JSON.stringify([task.team ?? null, provider, instanceId ?? null, model]);
    const group = groups.get(key);
    if (group) group.push(task);
    else groups.set(key, [task]);
  }
  return [...groups].map(([key, group]) => {
    const { team, target } = group[0]!;
    const count = (state: SwarmTask["state"]) =>
      group.filter((task) => task.state === state).length;
    return {
      key,
      name: team ?? modelSelectionDisplayName(target),
      model: team ? modelSelectionDisplayName(target) : null,
      target,
      total: group.length,
      done: count("completed"),
      waiting: count("waiting"),
      failed: count("failed"),
    };
  });
}

export function swarmSections(tasks: readonly SwarmTask[]) {
  return {
    waiting: tasks.filter((task) => task.state === "waiting"),
    working: tasks.filter((task) => ["starting", "working", "verifying"].includes(task.state)),
    queued: tasks.filter((task) => task.state === "queued"),
    done: tasks.filter((task) => task.state === "completed"),
    unfinished: tasks.filter((task) => isSwarmTaskTerminal(task) && task.state !== "completed"),
  };
}

/** A settled task points back to its worker because a passing verifier chat is archived. */
export function swarmActiveThreadId(task: SwarmTask): ThreadId | null {
  return isSwarmTaskTerminal(task)
    ? task.workerThreadId
    : (task.verifierThreadId ?? task.workerThreadId);
}

export function swarmStep(
  entry: WorkLogEntry,
  isCurrent: boolean,
  translate: typeof t,
): { title: string; preview: string | null } {
  const synaraTitle = deriveSynaraMcpToolTitle(
    {
      toolName: entry.toolName,
      title: entry.toolTitle,
      fallbackLabel: entry.label,
      status: entry.toolStatus,
    },
    translate,
  );
  if (synaraTitle) return { title: synaraTitle, preview: null };
  if (entry.command) {
    const { verb, target } = deriveReadableCommandDisplay(entry.command, isCurrent, translate);
    return { title: verb, preview: target };
  }
  if (isFileChangeWorkLogEntry(entry) && entry.changedFiles?.length) {
    return {
      title: translate("chat:timeline_edited"),
      preview: entry.changedFiles.map(basenameOfPath).join(", "),
    };
  }
  const title = entry.displayToolTitle ?? formatAgentActivityEntryTitle(entry);
  const preview = formatAgentActivityEntryPreview(entry);
  return { title, preview: preview === title ? null : preview };
}
