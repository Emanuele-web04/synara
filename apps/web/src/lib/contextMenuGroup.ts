import type { ContextMenuItem } from "@synara/contracts";

export interface ContextMenuGroupChild<T extends string> extends ContextMenuItem<T> {
  standaloneLabel?: string;
}

export function contextMenuGroup<T extends string>(
  parent: Omit<ContextMenuItem<T>, "children">,
  children: readonly ContextMenuGroupChild<T>[],
): ContextMenuItem<T>[] {
  const items = children.map(({ standaloneLabel: _standaloneLabel, ...item }) => item);
  if (children.length === 0) return [];
  if (children.length === 1) {
    const only = items[0]!;
    const { separatorBefore: _childSeparator, ...row } = only;
    return [
      {
        ...row,
        label: children[0]!.standaloneLabel ?? only.label,
        ...(parent.separatorBefore ? { separatorBefore: true } : {}),
      },
    ];
  }
  return [{ ...parent, children: items }];
}
