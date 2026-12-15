import type { ComputerUiNode } from "@synara/contracts";

import { clampTextToLength } from "./utf8Truncation.ts";

export function describeComputerUiTree(root: ComputerUiNode): string {
  const lines: string[] = [];
  const visit = (node: ComputerUiNode, depth: number): void => {
    const label = node.label ?? node.description ?? "(unlabelled)";
    const truncated = node.truncated === true ? " …(truncated)" : "";
    lines.push(
      `${"  ".repeat(depth)}${node.role}: ${label}${node.value ? ` = ${node.value}` : ""}${truncated}`,
    );
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(root, 0);
  return lines.join("\n");
}

export function clampNodeText(text: string, maxLength: number): string {
  return clampTextToLength(text, maxLength);
}
