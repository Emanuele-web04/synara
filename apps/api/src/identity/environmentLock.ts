export function hostEnvironmentLockKey(environmentId: string): string {
  return `host-environment:${environmentId}`;
}
