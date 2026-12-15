import type { DeviceUiNode, DeviceUiPoint } from "@synara/contracts";
import {
  flattenUiTree,
  resolveUiTreeTarget,
  uiTreeActivationPoint,
  type UiTreeTargetSpec,
} from "@synara/shared/uiTreeTargeting";

export interface DeviceUiTarget {
  readonly label?: string | undefined;
  readonly identifier?: string | undefined;
  readonly role?: string | undefined;
}

export function targetPhrase(target: DeviceUiTarget): string {
  return target.identifier === undefined
    ? `labelled ${JSON.stringify(target.label ?? "")}`
    : `with identifier ${describeTarget(target)}`;
}

export function describeTarget(target: DeviceUiTarget): string {
  const parts = [
    ...(target.identifier === undefined ? [] : [`#${target.identifier}`]),
    ...(target.label === undefined ? [] : [JSON.stringify(target.label)]),
  ];
  return parts.join(" ") || "(no target)";
}

export interface DeviceUiTargetMatch {
  readonly point: DeviceUiPoint;
  readonly node: DeviceUiNode;
  readonly onScreen: boolean;
}

export class DeviceUiTargetError extends Error {
  readonly candidates: readonly string[];
  /** Long lists are virtualized: a row further down is absent from the tree until scrolling reaches it, so a scroll loop must keep looking. */
  readonly notFound: boolean;

  constructor(message: string, candidates: readonly string[] = [], notFound = false) {
    // Candidates go in the message too: MCP tool errors and WsRpcError carry only the message.
    const listed =
      candidates.length === 0
        ? message
        : `${message} Elements on screen: ${candidates.join("; ")}.`;
    super(listed);
    this.name = "DeviceUiTargetError";
    this.candidates = candidates;
    this.notFound = notFound;
  }
}

const MAX_REPORTED_CANDIDATES = 12;

const childrenOf = (node: DeviceUiNode): readonly DeviceUiNode[] => node.children;

export function isTargetable(node: DeviceUiNode): boolean {
  if (node.unframed === true) return false;
  return (node.frame.width > 0 && node.frame.height > 0) || node.activationPoint !== null;
}

function labelledNodes(root: DeviceUiNode): readonly DeviceUiNode[] {
  return flattenUiTree(root, childrenOf).filter(
    (node) => node.label !== null && node.label.length > 0 && isTargetable(node),
  );
}

function identifiedNodes(root: DeviceUiNode, identifier: string): readonly DeviceUiNode[] {
  return flattenUiTree(root, childrenOf).filter(
    (node) => node.identifier === identifier && isTargetable(node),
  );
}

export function visibleLabels(root: DeviceUiNode): string[] {
  return labelledNodes(root).map((node) => node.label as string);
}

function tapPointForNode(node: DeviceUiNode): DeviceUiPoint {
  return uiTreeActivationPoint(node);
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function matchesRole(node: DeviceUiNode, role: string): boolean {
  const wanted = normalize(role);
  return (
    normalize(node.role) === wanted || (node.subrole !== null && normalize(node.subrole) === wanted)
  );
}

export function isOnScreen(node: DeviceUiNode, root: DeviceUiNode): boolean {
  const point = tapPointForNode(node);
  return (
    point.x >= root.frame.x &&
    point.x <= root.frame.x + root.frame.width &&
    point.y >= root.frame.y &&
    point.y <= root.frame.y + root.frame.height
  );
}

function describe(node: DeviceUiNode): string {
  const role = node.subrole === null ? node.role : `${node.role}/${node.subrole}`;
  const value = node.value === null ? "" : ` value=${JSON.stringify(node.value)}`;
  const identifier = node.identifier ? ` #${node.identifier}` : "";
  return `${role} ${JSON.stringify(node.label ?? "")}${identifier}${value}`;
}

export function findTarget(root: DeviceUiNode, target: DeviceUiTarget): DeviceUiTargetMatch {
  const identifier = target.identifier?.trim();
  if (identifier !== undefined && identifier.length > 0) {
    const match = resolveUiTreeTarget({
      pool: identifiedNodes(root, identifier),
      query: { label: target.label, role: target.role },
      spec: deviceTargetSpec(root, target, () =>
        identifierCandidates(root).slice(0, MAX_REPORTED_CANDIDATES),
      ),
    });
    return { point: tapPointForNode(match.node), node: match.node, onScreen: match.onScreen };
  }
  if (target.label === undefined || normalize(target.label).length === 0) {
    throw new DeviceUiTargetError("A tap target needs a non-empty label or identifier.");
  }
  const match = resolveUiTreeTarget({
    pool: labelledNodes(root),
    query: { label: target.label, role: target.role },
    spec: deviceTargetSpec(root, target),
  });
  return { point: tapPointForNode(match.node), node: match.node, onScreen: match.onScreen };
}

function identifierCandidates(root: DeviceUiNode): string[] {
  return flattenUiTree(root, childrenOf)
    .filter((node) => node.identifier && isTargetable(node) && isOnScreen(node, root))
    .map(describe);
}

function deviceTargetSpec(
  root: DeviceUiNode,
  target: DeviceUiTarget,
  candidates: (pool: readonly DeviceUiNode[]) => string[] = (pool) =>
    pool.slice(0, MAX_REPORTED_CANDIDATES).map(describe),
): UiTreeTargetSpec<DeviceUiNode> {
  return {
    labelOf: (node) => node.label ?? "",
    matchesRole,
    matchKey: normalize,
    exactKey: normalize,
    isOnScreen: (node) => isOnScreen(node, root),
    preferOnScreen: true,
    noMatch: (pool) => {
      const roleNote = target.role === undefined ? "" : ` with role ${JSON.stringify(target.role)}`;
      return new DeviceUiTargetError(
        `No element ${targetPhrase(target)}${roleNote} is in the accessibility tree. ` +
          `It may belong to a screen you have not opened yet; call device_describe_ui and use a label or identifier listed there.`,
        candidates(pool),
        true,
      );
    },
    ambiguous: (matches) =>
      new DeviceUiTargetError(
        `${matches.length} elements match ${describeTarget(target)}. ` +
          `Pass identifier or role to narrow it, or tap explicit coordinates from device_describe_ui.`,
        matches.slice(0, MAX_REPORTED_CANDIDATES).map(describe),
      ),
  };
}

export function deviceKeyboardTop(root: DeviceUiNode): number | null {
  const nodes = flattenUiTree(root, childrenOf);
  const keyboards = nodes.filter((node) => {
    if (
      node.unframed ||
      node.frame.width <= 0 ||
      node.frame.height <= 0 ||
      !Number.isFinite(node.frame.y) ||
      node.frame.y < root.frame.y ||
      node.frame.y >= root.frame.y + root.frame.height
    )
      return false;
    if (/^(?:AX)?Keyboard$/iu.test(node.role) || /^(?:AX)?Keyboard$/iu.test(node.subrole ?? "")) {
      return true;
    }
    // Xcode 27 flattens keyboard keys beside a GenericElement overlay; match system controls, not app keypads with single-character labels.
    if (node.role !== "GenericElement" || node.frame.width < root.frame.width * 0.8) return false;
    const controls = new Set(
      nodes
        .filter((key) => key.role === "Button" && key.identifier && isOnScreen(key, node))
        .map((key) => key.identifier),
    );
    return controls.has("space") && controls.has("delete") && controls.has("Return");
  });
  const explicit = keyboards.filter(
    (node) =>
      /^(?:AX)?Keyboard$/iu.test(node.role) || /^(?:AX)?Keyboard$/iu.test(node.subrole ?? ""),
  );
  if (explicit.length > 0) return Math.min(...explicit.map((node) => node.frame.y));
  const overlay = keyboards.reduce<DeviceUiNode | null>(
    (smallest, candidate) =>
      smallest === null ||
      candidate.frame.width * candidate.frame.height < smallest.frame.width * smallest.frame.height
        ? candidate
        : smallest,
    null,
  );
  return overlay?.frame.y ?? null;
}

const SAFE_BAND_INSET_FRACTION = 0.12;

const SCROLL_INCREMENT_FRACTION = 0.6;

/** Long enough to read as a drag; a flick would coast past. */
export const SCROLL_SWIPE_DURATION_MS = 400;

export interface DeviceScrollStep {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly durationMs: number;
}

export function planScrollStep(node: DeviceUiNode, root: DeviceUiNode): DeviceScrollStep | null {
  const inset = root.frame.height * SAFE_BAND_INSET_FRACTION;
  const bandTop = root.frame.y + inset;
  const bandBottom = Math.min(
    root.frame.y + root.frame.height - inset,
    (deviceKeyboardTop(root) ?? Infinity) - inset,
  );
  if (bandBottom <= bandTop) {
    throw new DeviceUiTargetError(
      "The software keyboard leaves no safe scrolling area; dismiss it before scrolling.",
    );
  }
  const centre = node.frame.y + node.frame.height / 2;

  if (centre >= bandTop && centre <= bandBottom) return null;

  const increment = root.frame.height * SCROLL_INCREMENT_FRACTION;
  const midX = root.frame.x + root.frame.width / 2;
  const screenCentre = (bandTop + bandBottom) / 2;
  const distance = Math.min(increment, Math.abs(centre - screenCentre));
  const from = centre > bandBottom ? screenCentre + distance / 2 : screenCentre - distance / 2;
  const to = centre > bandBottom ? from - distance : from + distance;

  return { fromX: midX, fromY: from, toX: midX, toY: to, durationMs: SCROLL_SWIPE_DURATION_MS };
}

export type DeviceTapRequest =
  | { readonly kind: "point"; readonly x: number; readonly y: number }
  | { readonly kind: "element"; readonly target: DeviceUiTarget };

export function readTapRequest(input: {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly label?: string | undefined;
  readonly identifier?: string | undefined;
  readonly role?: string | undefined;
}): DeviceTapRequest {
  const hasPoint = input.x !== undefined && input.y !== undefined;
  if (input.label !== undefined || input.identifier !== undefined) {
    if (hasPoint) {
      throw new DeviceUiTargetError(
        "A tap takes either an element (identifier or label, with optional role) or x and y, not both. " +
          "Pass the element alone to let Synara resolve its own tap point.",
      );
    }
    return {
      kind: "element",
      target: { label: input.label, identifier: input.identifier, role: input.role },
    };
  }
  if (!hasPoint) {
    throw new DeviceUiTargetError(
      "A tap needs an element (identifier or label, with optional role) or both x and y. " +
        "Prefer the element: Synara then resolves its own tap point from the accessibility tree.",
    );
  }
  return { kind: "point", x: input.x as number, y: input.y as number };
}
