export const WORKSPACE_PATH_IS_DIRECTORY_CODE = "WORKSPACE_PATH_IS_DIRECTORY";

export const LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE = "LOCAL_PREVIEW_PATH_IS_DIRECTORY";

const DIRECTORY_PATH_ERROR_CODES: ReadonlySet<string> = new Set([
  WORKSPACE_PATH_IS_DIRECTORY_CODE,
  LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE,
]);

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
