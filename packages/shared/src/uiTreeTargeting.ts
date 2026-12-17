/**
 * An exact label wins over a longer one containing it; ambiguity is refused, never guessed.
 * The calling family builds the refusals since error type, wording and candidate count are transport decisions.
 */

export interface UiTreeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface UiTreePoint {
  readonly x: number;
  readonly y: number;
}

export function flattenUiTree<TNode>(
  root: TNode,
  childrenOf: (node: TNode) => readonly TNode[],
): readonly TNode[] {
  const nodes: TNode[] = [];
  const visit = (node: TNode): void => {
    nodes.push(node);
    for (const child of childrenOf(node)) visit(child);
  };
  visit(root);
  return nodes;
}

/** UIKit merges a settings row and its switch into one element, so the frame centre is dead space that swallows taps. */
export function uiTreeActivationPoint(node: {
  readonly frame: UiTreeRect;
  readonly activationPoint?: UiTreePoint | null | undefined;
}): UiTreePoint {
  return (
    node.activationPoint ?? {
      x: node.frame.x + node.frame.width / 2,
      y: node.frame.y + node.frame.height / 2,
    }
  );
}

export interface UiTreeQuery {
  readonly label?: string | undefined;
  readonly role?: string | undefined;
}

export interface UiTreeTargetMatch<TNode> {
  readonly onScreen: boolean;
  readonly node: TNode;
}

export interface UiTreeTargetSpec<TNode> {
  readonly labelOf: (node: TNode) => string;
  readonly matchesRole: (node: TNode, role: string) => boolean;
  readonly matchKey: (label: string) => string;
  /** Kept separate from `matchKey` because the families disagree on how strict promotion to an exact match should be. */
  readonly exactKey: (label: string) => string;
  readonly isOnScreen: (node: TNode) => boolean;
  /** Judge ambiguity among on-screen matches first, since a long list repeating one label is otherwise unresolvable. */
  readonly preferOnScreen: boolean;
  readonly noMatch: (pool: readonly TNode[]) => Error;
  readonly ambiguous: (matches: readonly TNode[]) => Error;
}

/** `pool` is already flattened and scoped because the "nothing matched" refusal must list that same scope; deriving it twice lets them drift. */
export function resolveUiTreeTarget<TNode>(input: {
  readonly pool: readonly TNode[];
  readonly query: UiTreeQuery;
  readonly spec: UiTreeTargetSpec<TNode>;
}): UiTreeTargetMatch<TNode> {
  const { pool, query, spec } = input;
  const role = query.role;
  const byRole = role === undefined ? pool : pool.filter((node) => spec.matchesRole(node, role));
  const matches = query.label === undefined ? byRole : matchesForLabel(byRole, query.label, spec);
  if (matches.length === 0) throw spec.noMatch(pool);

  const ranked = spec.preferOnScreen ? preferOnScreenMatches(matches, spec) : matches;
  if (ranked.length > 1) throw spec.ambiguous(ranked);

  const node = ranked[0] as TNode;
  return { onScreen: spec.isOnScreen(node), node };
}

function matchesForLabel<TNode>(
  nodes: readonly TNode[],
  label: string,
  spec: UiTreeTargetSpec<TNode>,
): readonly TNode[] {
  const exact = spec.exactKey(label);
  const exactMatches = nodes.filter((node) => spec.exactKey(spec.labelOf(node)) === exact);
  if (exactMatches.length > 0) return exactMatches;
  const wanted = spec.matchKey(label);
  return nodes.filter((node) => spec.matchKey(spec.labelOf(node)).includes(wanted));
}

function preferOnScreenMatches<TNode>(
  matches: readonly TNode[],
  spec: UiTreeTargetSpec<TNode>,
): readonly TNode[] {
  const visible = matches.filter((node) => spec.isOnScreen(node));
  return visible.length > 0 ? visible : matches;
}
