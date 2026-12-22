import { useRouter, useRouterState } from "@tanstack/react-router";

interface CommittedPathnameRouterState {
  readonly isLoading: boolean;
  readonly location: { readonly pathname: string };
  readonly resolvedLocation?: { readonly pathname: string } | undefined;
}

/** Router publishes location (isLoading) before matches, so hold the old pathname while loading; use location.pathname, not a match's. */
export function resolveCommittedPathname(
  state: CommittedPathnameRouterState,
  heldPathname: string | null,
): string {
  if (!state.isLoading) {
    return state.location.pathname;
  }
  return heldPathname ?? (state.resolvedLocation ?? state.location).pathname;
}

const heldPathnameByRouter = new WeakMap<object, string>();

export function useCommittedPathname(): string {
  const router = useRouter();
  return useRouterState({
    select: (state) => {
      const pathname = resolveCommittedPathname(state, heldPathnameByRouter.get(router) ?? null);
      heldPathnameByRouter.set(router, pathname);
      return pathname;
    },
  });
}
