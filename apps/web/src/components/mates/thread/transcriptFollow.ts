import { getScrollContainerDistanceFromBottom as below } from "~/chat-scroll";

export const TAIL_SLACK = 48;
export const FAR = 240;

export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface FollowState {
  readonly following: boolean;
  readonly lastTop: number;
}

export const initialFollow: FollowState = { following: true, lastTop: 0 };

export function afterScroll(state: FollowState, metrics: ScrollMetrics): FollowState {
  const rest = below(metrics);
  if (metrics.scrollTop < state.lastTop && rest > 1) {
    return { following: false, lastTop: metrics.scrollTop };
  }
  if (rest < TAIL_SLACK) return { following: true, lastTop: metrics.scrollTop };
  return { following: state.following, lastTop: metrics.scrollTop };
}

export function shouldPin(state: FollowState, metrics: ScrollMetrics): boolean {
  if (!state.following) return false;
  return !(metrics.scrollTop < state.lastTop && below(metrics) > 1);
}

export function showsLatest(
  state: FollowState,
  metrics: ScrollMetrics,
  shownBefore: boolean,
): boolean {
  return !state.following && below(metrics) > (shownBefore ? TAIL_SLACK : FAR);
}
