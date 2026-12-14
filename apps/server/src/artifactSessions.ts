import { Effect, ServiceMap } from "effect";
import { artifactAccess, artifactOwner } from "./artifacts";
import { currentAccountIdentity } from "./proEntitlementRegistry";

// Only the verified Remote bridge can bind a device. A QR bearer, page script
// or RPC payload cannot grant account authority. Keep owner RPCs unchanged.
const leases = new Map<string, () => boolean>();
export const CurrentArtifactDevice = ServiceMap.Reference<(() => boolean) | undefined>(
  "synara/ws/ArtifactDevice",
  { defaultValue: () => undefined },
);
export function bindArtifactDevice(sessionId: string, userId: string) {
  const owner = artifactOwner();
  if (!owner || currentAccountIdentity()?.userId !== userId) return () => {};
  const valid = (): boolean => leases.get(sessionId) === valid && artifactOwner() === owner;
  leases.set(sessionId, valid);
  return () => {
    if (leases.get(sessionId) === valid) leases.delete(sessionId);
  };
}
export function artifactDeviceForSession(sessionId: string) {
  return leases.get(sessionId);
}

export const hasArtifactDevice = Effect.gen(function* () {
  const valid = yield* CurrentArtifactDevice;
  return valid?.() === true;
});
export const artifactDeviceAllowed = (scope: string | undefined) =>
  Effect.map(hasArtifactDevice, (approved) => approved && scope === artifactAccess().scope);
