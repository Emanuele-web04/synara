// FILE: MateReactor.ts (service)
// Purpose: Tag for the SynMate background reactor (settlement, reports, new-project cards).
// Layer: Server reactor service

import { ServiceMap } from "effect";

export interface MateReactorShape {
  readonly ready: true;
}

export class MateReactor extends ServiceMap.Service<MateReactor, MateReactorShape>()(
  "synara/mates/Services/MateReactor",
) {}
