/** Keep a null URL: the login can carry a Team slug, and GitHub App actors have no login-addressable avatar. */
export function githubAvatarUrlForLogin(login: string | null | undefined): string | null {
  const trimmed = login?.trim();
  if (!trimmed || trimmed.startsWith("app/")) return null;
  return `https://avatars.githubusercontent.com/${encodeURIComponent(trimmed)}?size=64`;
}
