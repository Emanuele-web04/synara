import { AccountApiError } from "@synara/shared/account";

export function findAccountApiError(error: unknown): AccountApiError | undefined {
  for (let value: unknown = error, depth = 0; value && depth < 6; depth++) {
    if (value instanceof AccountApiError) return value;
    value = value instanceof Error ? value.cause : undefined;
  }
  return undefined;
}

export function isAccountRefusal(error: unknown): boolean {
  return findAccountApiError(error)?.status === 403;
}

/**
 * The owner lacks remote access (no subscription, or not enrolled while access
 * is test-only). Unlike an ownership denial, this keeps device trust and can
 * clear on its own once the owner gains access.
 */
export function isRemoteAccessRefusal(error: unknown): boolean {
  const refusal = findAccountApiError(error);
  return (
    refusal?.status === 403 &&
    (refusal.code === "subscription_required" ||
      (refusal.code === "not_host_owner" &&
        refusal.message === "Remote test access is not enabled for this account"))
  );
}
