import { useLocalAppSettings } from "~/appSettings";
import { useStore } from "~/store";

export function resolveSpacesEnabled(
  preference: boolean | undefined,
  spaces: readonly unknown[],
): boolean {
  return preference ?? spaces.length > 0;
}

export function useSpacesEnabled(): boolean {
  const [settings] = useLocalAppSettings();
  return useStore((state) => resolveSpacesEnabled(settings.spacesEnabled, state.spaces));
}
