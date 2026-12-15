import type { ServerKeepAwakeState } from "@synara/contracts";
import { useEffect, useState } from "react";
import { onServerKeepAwakeUpdated } from "../wsNativeApi";

export function useKeepAwakeState(): ServerKeepAwakeState | null {
  const [state, setState] = useState<ServerKeepAwakeState | null>(null);
  useEffect(() => onServerKeepAwakeUpdated((payload) => setState(payload.keepAwake)), []);
  return state;
}
