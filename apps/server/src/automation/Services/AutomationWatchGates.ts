// FILE: AutomationWatchGates.ts
// Purpose: The heartbeat watch gate checker the scheduler hands to each due pass. It is its own
//          service because the pull request service it reads starts after AutomationService.
// Layer: Automation service tag

import { ServiceMap } from "effect";

import type { WatchGateEvaluator } from "../watchGateProbes.ts";

export interface AutomationWatchGatesShape {
  readonly evaluate: WatchGateEvaluator;
}

export class AutomationWatchGates extends ServiceMap.Service<
  AutomationWatchGates,
  AutomationWatchGatesShape
>()("synara/automation/Services/AutomationWatchGates") {}
