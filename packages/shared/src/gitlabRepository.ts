// FILE: gitlabRepository.ts
// Purpose: GitLab remote parsing and repository references. A GitLab reference is
//          `host/namespace…/project` (`gitlab.com/acme/app`, `git.example.com/group/sub/app`). Its
//          first segment is a hostname with a dot, which a GitHub `owner/repo` owner can never be,
//          so the server and the web tell the two apart from the string alone.
// Exports: GitLabProjectRef, parseGitLabRemoteUrl, isLikelyGitLabHost, gitlabRepositoryReference,
//          parseGitLabRepositoryReference, isGitLabRepositoryReference,
//          repositoryHostingServiceName, gitlabProjectWebUrl

export interface GitLabProjectRef {
  /** Lowercased web host. Keeps a port only when an HTTP(S) remote named one; SSH ports are not web ports. */
  readonly host: string;
  /** Namespace path with subgroups and the project, without `.git` (`group/sub/app`). */
  readonly path: string;
}

const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_PATTERN = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+(?::\\d{1,5})?$`);
const PATH_SEGMENT_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);

function normalizeHost(host: string): string | null {
  const normalized = host.trim().toLowerCase();
  return HOST_PATTERN.test(normalized) ? normalized : null;
}

function normalizePath(path: string): string | null {
  const trimmed = path
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const segments = trimmed.split("/");
  if (segments.length < 2) return null;
  for (const segment of segments) {
    if (!PATH_SEGMENT_PATTERN.test(segment) || segment.endsWith(".")) return null;
  }
  return segments.join("/");
}

function hostWithoutPort(host: string): string {
  return host.replace(/:\d+$/, "");
}

function projectRef(host: string | null, path: string | null): GitLabProjectRef | null {
  if (!host || !path || GITHUB_HOSTS.has(hostWithoutPort(host))) return null;
  return { host, path };
}

/**
 * Parse a git remote URL that could point at a GitLab project: HTTP(S), `ssh://`, and scp-like
 * `git@host:group/project.git` forms on any host except GitHub. Credentials in the URL are
 * dropped. Whether the host really runs GitLab is decided separately.
 */
export function parseGitLabRemoteUrl(url: string | null | undefined): GitLabProjectRef | null {
  const trimmed = url?.trim() ?? "";
  if (trimmed.length === 0) return null;

  const scpLike = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)([^\s]+)$/.exec(trimmed);
  if (scpLike) {
    return projectRef(normalizeHost(scpLike[1] ?? ""), normalizePath(scpLike[2] ?? ""));
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  const isWeb = protocol === "https:" || protocol === "http:";
  const isSsh = protocol === "ssh:" || protocol === "git+ssh:" || protocol === "ssh+git:";
  if (!isWeb && !isSsh) return null;
  if (parsed.search.length > 0 || parsed.hash.length > 0) return null;
  const host = isWeb && parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  return projectRef(normalizeHost(host), normalizePath(path));
}

/** GitLab.com, or a host named after GitLab (`gitlab.example.com`, `gitlab-ce.corp.net`). */
export function isLikelyGitLabHost(host: string): boolean {
  const labels = hostWithoutPort(host.trim().toLowerCase()).split(".");
  return labels.some((label) => label.startsWith("gitlab"));
}

export function gitlabRepositoryReference(project: GitLabProjectRef): string {
  return `${project.host}/${project.path}`;
}

export function parseGitLabRepositoryReference(
  reference: string | null | undefined,
): GitLabProjectRef | null {
  const trimmed = reference?.trim() ?? "";
  const separator = trimmed.indexOf("/");
  if (separator <= 0) return null;
  return projectRef(
    normalizeHost(trimmed.slice(0, separator)),
    normalizePath(trimmed.slice(separator + 1)),
  );
}

/** True for `host/namespace/project` references; false for GitHub `owner/repo`. */
export function isGitLabRepositoryReference(reference: string | null | undefined): boolean {
  return parseGitLabRepositoryReference(reference) !== null;
}

/** The service a repository reference lives on, for agent prompts that name where its text came from. */
export function repositoryHostingServiceName(
  reference: string | null | undefined,
): "GitHub" | "GitLab" {
  return isGitLabRepositoryReference(reference) ? "GitLab" : "GitHub";
}

export function gitlabProjectWebUrl(project: GitLabProjectRef): string {
  return `https://${project.host}/${project.path}`;
}
