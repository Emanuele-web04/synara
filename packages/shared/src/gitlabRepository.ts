// A GitLab reference's first segment is a dotted hostname, which a GitHub owner never is, so the two are told apart from the string.

export interface GitLabProjectRef {
  readonly host: string;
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

export function isGitLabRepositoryReference(reference: string | null | undefined): boolean {
  return parseGitLabRepositoryReference(reference) !== null;
}

export function repositoryHostingServiceName(
  reference: string | null | undefined,
): "GitHub" | "GitLab" {
  return isGitLabRepositoryReference(reference) ? "GitLab" : "GitHub";
}

export function gitlabProjectWebUrl(project: GitLabProjectRef): string {
  return `https://${project.host}/${project.path}`;
}
