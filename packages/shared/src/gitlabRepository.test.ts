import { describe, expect, it } from "vitest";

import {
  gitlabProjectWebUrl,
  gitlabRepositoryReference,
  isGitLabRepositoryReference,
  isLikelyGitLabHost,
  parseGitLabRemoteUrl,
  parseGitLabRepositoryReference,
  repositoryHostingServiceName,
} from "./gitlabRepository";

describe("parseGitLabRemoteUrl", () => {
  it.each([
    ["git@gitlab.com:acme/app.git", { host: "gitlab.com", path: "acme/app" }],
    ["https://gitlab.com/acme/app.git", { host: "gitlab.com", path: "acme/app" }],
    ["https://gitlab.com/acme/app", { host: "gitlab.com", path: "acme/app" }],
    // Nested groups keep every segment.
    [
      "git@gitlab.example.com:group/sub/team/app.git",
      { host: "gitlab.example.com", path: "group/sub/team/app" },
    ],
    [
      "https://gitlab.example.com/group/sub/app.git/",
      { host: "gitlab.example.com", path: "group/sub/app" },
    ],
    // SSH ports are not web ports; HTTP(S) ports are.
    [
      "ssh://git@gitlab.example.com:2222/group/sub/app.git",
      { host: "gitlab.example.com", path: "group/sub/app" },
    ],
    [
      "https://git.example.com:8443/group/app.git",
      { host: "git.example.com:8443", path: "group/app" },
    ],
    // Credentials never survive into the reference.
    [
      "https://oauth2:secret-token@GitLab.Example.com/Group/App.git",
      { host: "gitlab.example.com", path: "Group/App" },
    ],
  ])("parses %s", (url, expected) => {
    expect(parseGitLabRemoteUrl(url)).toEqual(expected);
  });

  it.each([
    "",
    "git@github.com:acme/app.git",
    "https://github.com/acme/app.git",
    "https://gitlab.com/app",
    "file:///srv/git/app.git",
    "/srv/git/app.git",
    "C:\\repos\\app",
    "git@local-alias:acme/app.git",
    "https://gitlab.com/acme/../app",
    "https://gitlab.com/acme/app?x=1",
  ])("rejects %s", (url) => {
    expect(parseGitLabRemoteUrl(url)).toBeNull();
  });
});

describe("isLikelyGitLabHost", () => {
  it("matches GitLab.com and hosts named after GitLab", () => {
    expect(isLikelyGitLabHost("gitlab.com")).toBe(true);
    expect(isLikelyGitLabHost("gitlab.example.com:8443")).toBe(true);
    expect(isLikelyGitLabHost("code.gitlab-ce.corp.net")).toBe(true);
    expect(isLikelyGitLabHost("git.example.com")).toBe(false);
    expect(isLikelyGitLabHost("bitbucket.org")).toBe(false);
  });
});

describe("GitLab repository references", () => {
  it("round-trips a nested-group project and builds its web URL", () => {
    const project = { host: "gitlab.example.com", path: "group/sub/app" };
    const reference = gitlabRepositoryReference(project);
    expect(reference).toBe("gitlab.example.com/group/sub/app");
    expect(parseGitLabRepositoryReference(reference)).toEqual(project);
    expect(gitlabProjectWebUrl(project)).toBe("https://gitlab.example.com/group/sub/app");
  });

  it("tells GitLab references from GitHub owner/repo", () => {
    expect(isGitLabRepositoryReference("gitlab.com/acme/app")).toBe(true);
    expect(isGitLabRepositoryReference("git.example.com:8443/acme/app")).toBe(true);
    expect(isGitLabRepositoryReference("acme/app")).toBe(false);
    expect(isGitLabRepositoryReference("acme/app.js")).toBe(false);
    expect(isGitLabRepositoryReference("github.com/acme/app")).toBe(false);
    expect(isGitLabRepositoryReference("gitlab.com/app")).toBe(false);
  });

  it("names the hosting service of a reference", () => {
    expect(repositoryHostingServiceName("gitlab.example.com/group/sub/app")).toBe("GitLab");
    expect(repositoryHostingServiceName("acme/app")).toBe("GitHub");
    expect(repositoryHostingServiceName(null)).toBe("GitHub");
  });
});
