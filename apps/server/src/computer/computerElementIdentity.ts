import type { ComputerRect, ComputerTarget, ComputerUiNode } from "@synara/contracts";

// Native handles stay inside the server. Neither the provider-facing ref nor
// the public ComputerTarget schema exposes an actuator token.
interface NativeIdentity {
  readonly token: string;
  readonly generation: string | undefined;
}
const nativeIdentities = new WeakMap<ComputerUiNode, NativeIdentity>();
interface ScrollObservation {
  readonly bounds: ComputerRect;
  readonly desktopEpoch: number;
}
const clippedScrollCenters = new WeakMap<ComputerUiNode, ScrollObservation | null>();
const observedRefs = new WeakMap<object, ComputerUiNode>();
const observedElement = Symbol("computerObservedElement");

type ObservedComputerTarget = ComputerTarget & {
  readonly [observedElement]?: ComputerUiNode;
};

export function registerNativeComputerElement(
  node: ComputerUiNode,
  identity: NativeIdentity,
  // null marks a clipped center that needs an explicit screenshot point.
  scrollObservation: ScrollObservation | null | undefined,
): void {
  nativeIdentities.set(node, identity);
  if (scrollObservation !== undefined) clippedScrollCenters.set(node, scrollObservation);
}

export function retainComputerElementRef<T extends object>(ref: T, node: ComputerUiNode): T {
  if (nativeIdentities.has(node)) observedRefs.set(ref, node);
  return ref;
}

export function computerRefNeedsScrollCoordinates(ref: object): boolean {
  const node = observedRefs.get(ref);
  return node !== undefined && clippedScrollCenters.get(node) === null;
}

export function observedScrollViewport(
  target: ComputerTarget | null,
): ScrollObservation | undefined {
  const node = target && observedComputerTargetNode(target);
  return node ? (clippedScrollCenters.get(node) ?? undefined) : undefined;
}

export function observedComputerTargetGeneration(target: ComputerTarget): string | undefined {
  const node = observedComputerTargetNode(target);
  return node && nativeIdentities.get(node)?.generation;
}

export function computerElementRefIdentity(ref: object): NativeIdentity | undefined {
  const node = observedRefs.get(ref);
  return node ? nativeIdentities.get(node) : undefined;
}

export function bindComputerTargetRef(target: ComputerTarget, ref: object): ComputerTarget {
  const node = observedRefs.get(ref);
  // Enumerable symbols survive internal object spreads, but JSON/provider
  // serialization cannot carry or manufacture this server-owned binding.
  if (!node) return target;
  const bound: ObservedComputerTarget = { ...target, [observedElement]: node };
  return bound;
}

export function observedComputerTargetNode(target: ComputerTarget): ComputerUiNode | undefined {
  return (target as ObservedComputerTarget)[observedElement];
}
