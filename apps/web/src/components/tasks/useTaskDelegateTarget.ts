import type { ProjectId, Todo } from "@synara/contracts";
import { useMemo, useState } from "react";

import { useLatestProjectStore } from "../../latestProjectStore";
import { useStore } from "../../store";

export type DelegateTarget =
  | { readonly kind: "project"; readonly projectId: ProjectId }
  | { readonly kind: "folder"; readonly path: string };

export function useTaskDelegateTarget(todoProjectId: Todo["projectId"]) {
  const projects = useStore((state) => state.projects);
  const latestProjectId = useLatestProjectStore((state) => state.latestProjectId);
  const userProjects = useMemo(
    () => projects.filter((project) => project.kind === "project"),
    [projects],
  );
  const projectOptions = useMemo(
    () => userProjects.map((project) => ({ id: project.id, name: project.name })),
    [userProjects],
  );
  const [selectedTarget, setTarget] = useState<DelegateTarget | null>(null);
  const seedFallback = () =>
    userProjects.find((project) => project.id === latestProjectId)?.id ??
    userProjects[0]?.id ??
    null;
  const [fallbackProjectId, setFallbackProjectId] = useState(seedFallback);
  if (fallbackProjectId === null && userProjects.length > 0) {
    setFallbackProjectId(seedFallback());
  }
  const preferredProjectId = todoProjectId ?? fallbackProjectId;
  const projectId = userProjects.some((project) => project.id === preferredProjectId)
    ? preferredProjectId
    : null;
  const target = useMemo<DelegateTarget | null>(
    () => selectedTarget ?? (projectId ? { kind: "project", projectId } : null),
    [projectId, selectedTarget],
  );
  const targetProject =
    target?.kind === "project"
      ? (userProjects.find((project) => project.id === target.projectId) ?? null)
      : null;

  return { target, setTarget, projectOptions, targetProject };
}

export type TaskDelegateTargetState = ReturnType<typeof useTaskDelegateTarget>;
