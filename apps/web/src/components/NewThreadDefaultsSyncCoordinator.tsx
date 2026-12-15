import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  createNewThreadDefaultsSync,
  type NewThreadDefaultsSync,
} from "../lib/newThreadDefaultsSync";
import { serverSettingsQueryOptions } from "../lib/serverReactQuery";
import { ensureNativeApi } from "../nativeApi";

export function NewThreadDefaultsSyncCoordinator() {
  const serverDefaults = useQuery(serverSettingsQueryOptions()).data?.newThreadDefaults;
  const syncRef = useRef<NewThreadDefaultsSync | null>(null);

  useEffect(() => {
    const sync = createNewThreadDefaultsSync({
      store: useComposerDraftStore,
      write: async (patch) =>
        (await ensureNativeApi().server.updateSettings({ newThreadDefaults: patch }))
          ?.newThreadDefaults,
    });
    syncRef.current = sync;
    return () => {
      sync.dispose();
      syncRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (serverDefaults) syncRef.current?.receive(serverDefaults);
  }, [serverDefaults]);

  return null;
}
