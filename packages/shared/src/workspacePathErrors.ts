/** RPC error code when a workspace read targets an existing directory instead of a file. */
export const WORKSPACE_PATH_IS_DIRECTORY_CODE = "WORKSPACE_PATH_IS_DIRECTORY";

/** RPC error code when an absolute preview target is an existing directory. */
export const LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE = "LOCAL_PREVIEW_PATH_IS_DIRECTORY";

const DIRECTORY_PATH_ERROR_CODES: ReadonlySet<string> = new Set([
  WORKSPACE_PATH_IS_DIRECTORY_CODE,
  LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE,
]);

/** True for the RPC errors raised when a chat reference resolved to a directory. */
export function isDirectoryPathError(
  error: unknown,
): error is { readonly code: string; readonly message?: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    DIRECTORY_PATH_ERROR_CODES.has(error.code)
  );
}
