// Copies a Git checkout between paired computers using a pack relative to a
// verified destination commit. Snapshot objects and checkout run in a private
// repository so local Git configuration never executes handoff filters or hooks.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import {
  REMOTE_THREAD_HANDOFF_GIT_MAX_BYTES,
  type RemoteThreadHandoffGitArtifact,
} from "@synara/contracts";

import { GitCommandError } from "./Errors";
import { GitCore, type ExecuteGitInput } from "./Services/GitCore";

const MAX_PACK_BYTES = REMOTE_THREAD_HANDOFF_GIT_MAX_BYTES;
const MAX_TREE_BYTES = 512 * 1024 * 1024;
const MAX_LIST_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 50_000;
const MAX_BASE_CANDIDATES = 64;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MARKER = "synara-remote-handoff.json";

const fail = (cwd: string, detail: string) =>
  new GitCommandError({ operation: "RemoteHandoffGit", command: "git handoff", cwd, detail });

const disk = <A>(cwd: string, detail: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => fail(cwd, detail) });

const isolatedGitEnvironment = (empty: string): NodeJS.ProcessEnv => ({
  GIT_CONFIG_GLOBAL: empty,
  GIT_CONFIG_SYSTEM: empty,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_GRAFT_FILE: empty,
  GIT_AUTHOR_NAME: "Synara Handoff",
  GIT_AUTHOR_EMAIL: "handoff@synara.local",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Synara Handoff",
  GIT_COMMITTER_EMAIL: "handoff@synara.local",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
});

type GitOptions = Pick<ExecuteGitInput, "stdin" | "stdoutFile" | "allowNonZeroExit" | "env">;

// Keep the user's ignore rules for read-only enumeration. Isolated operations
// override the global/system configuration as well as repo-local paths.
const runGit = (
  cwd: string,
  description: string,
  args: ReadonlyArray<string>,
  options?: GitOptions,
) =>
  Effect.gen(function* () {
    const git = yield* GitCore;
    const unsets = Object.fromEntries(
      Object.keys(process.env)
        .filter((name) => /^GIT_/i.test(name))
        .map((name) => [name, undefined]),
    );
    return yield* git
      .execute({
        operation: description,
        cwd,
        args: [
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.untrackedCache=false",
          "-c",
          "core.useReplaceRefs=false",
          "-c",
          "core.protectHFS=true",
          "-c",
          "core.protectNTFS=true",
          "-c",
          "maintenance.auto=false",
          "-c",
          "gc.auto=0",
          "-c",
          "protocol.allow=never",
          ...args,
        ],
        env: {
          ...unsets,
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_LITERAL_PATHSPECS: "1",
          ...options?.env,
        },
        maxOutputBytes: MAX_LIST_BYTES,
        timeoutMs: 30_000,
        ...(options?.stdin === undefined ? {} : { stdin: options.stdin }),
        ...(options?.stdoutFile === undefined ? {} : { stdoutFile: options.stdoutFile }),
        ...(options?.allowNonZeroExit === undefined
          ? {}
          : { allowNonZeroExit: options.allowNonZeroExit }),
      })
      .pipe(Effect.mapError(() => fail(cwd, description)));
  });

const output = (...args: Parameters<typeof runGit>) =>
  runGit(...args).pipe(Effect.map(({ stdout }) => stdout));

const oneLine = (text: string) => text.replace(/\r?\n$/, "");
const nulList = (text: string) => (text.length === 0 ? [] : text.slice(0, -1).split("\0"));
const nulBytes = (entries: ReadonlyArray<string>) =>
  Buffer.from(entries.length === 0 ? "" : entries.join("\0") + "\0");

const missing = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";

const lstatIfPresent = (file: string) =>
  fs.lstat(file).catch((cause: unknown) => {
    if (missing(cause)) return undefined;
    throw cause;
  });

function repository(cwd: string) {
  return Effect.gen(function* () {
    const root = yield* disk(cwd, "The Git worktree is unavailable.", () => fs.realpath(cwd));
    const top = yield* output(root, "Choose a project at the root of a Git worktree.", [
      "rev-parse",
      "--show-toplevel",
    ]);
    const topRoot = yield* disk(root, "The Git root is unavailable.", () =>
      fs.realpath(oneLine(top)),
    );
    if (topRoot !== root)
      return yield* fail(root, "Choose a project at the root of a Git worktree.");
    const metadata = yield* output(root, "Could not read the Git repository format.", [
      "rev-parse",
      "--is-shallow-repository",
      "--show-object-format",
      "HEAD",
    ]);
    const [shallow, format, head] = metadata.split(/\r?\n/);
    if (shallow !== "false" || format !== "sha1" || !head || !COMMIT.test(head)) {
      return yield* fail(root, "Handoff requires a non-shallow SHA-1 Git worktree with a commit.");
    }
    const unsupported = yield* runGit(
      root,
      "Could not check the Git worktree configuration.",
      [
        "config",
        "--get-regexp",
        "^(extensions\.partialclone|remote\..*\.promisor|core\.sparsecheckout)$",
      ],
      { allowNonZeroExit: true },
    );
    if (
      unsupported.code !== 1 &&
      (unsupported.code !== 0 ||
        unsupported.stdout
          .split(/\r?\n/)
          .some((entry) => entry && !/^core\.sparsecheckout (false|no|off|0)$/i.test(entry)))
    ) {
      return yield* fail(root, "Handoff does not support sparse or partial Git checkouts.");
    }
    const gitPaths = yield* output(root, "Could not locate Git metadata.", [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--git-path",
      "objects",
    ]);
    const [commonDir, objects] = gitPaths.split(/\r?\n/);
    if (!commonDir || !objects || !path.isAbsolute(commonDir) || !path.isAbsolute(objects)) {
      return yield* fail(root, "Could not locate Git metadata.");
    }
    return { root, head, commonDir, objects };
  });
}
type Repository = Effect.Success<ReturnType<typeof repository>>;

export const readRemoteHandoffGitBase = ({ cwd }: { readonly cwd: string }) =>
  repository(cwd).pipe(Effect.map(({ head }) => head));

export const describeRemoteHandoffGitDestination = ({ cwd }: { readonly cwd: string }) =>
  Effect.gen(function* () {
    const repo = yield* repository(cwd);
    const commits = yield* output(repo.root, "Could not read the destination Git history.", [
      "rev-list",
      "--date-order",
      "--max-count=" + MAX_BASE_CANDIDATES,
      repo.head,
    ]);
    const baseCandidates = commits.split(/\r?\n/).filter((commit) => COMMIT.test(commit));
    return { baseCommit: repo.head, baseCandidates };
  });

// Worktree names are validated before any file access and before checkout.
// Portable validation also catches case and Unicode collisions on the receiver.
function validatePaths(cwd: string, files: ReadonlyArray<string>) {
  const segments = new Map<string, { name: string; leaf: boolean }>();
  if (files.length > MAX_FILES) throw fail(cwd, "The Git worktree has too many files to hand off.");
  for (const file of files) {
    const names = file.split("/");
    let key = "";
    for (const [index, name] of names.entries()) {
      if (
        !name ||
        name === "." ||
        name === ".." ||
        /[<>:"\\|?*\p{Cc}\uFFFD]/u.test(name) ||
        /[ .]$/.test(name) ||
        /^(?:\.git|git~[1-9]|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?)$/i.test(name)
      )
        throw fail(cwd, "The Git worktree contains a filename that is unsafe on another computer.");
      key += "/" + name.normalize("NFC").toLowerCase();
      const leaf = index === names.length - 1;
      const previous = segments.get(key);
      if (previous && (previous.name !== name || previous.leaf !== leaf)) {
        throw fail(cwd, "The Git worktree contains paths that collide on another computer.");
      }
      segments.set(key, { name, leaf });
    }
  }
}

function treeEntries(cwd: string, text: string) {
  let total = 0;
  return nulList(text).map((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, type, id, size] = entry.slice(0, tab).trimEnd().split(/ +/);
    if (
      tab < 0 ||
      !mode ||
      type !== "blob" ||
      !id ||
      !COMMIT.test(id) ||
      !["100644", "100755", "120000"].includes(mode)
    ) {
      throw fail(cwd, "Handoff does not support Git submodules or special file modes.");
    }
    const bytes = size && /^\d+$/.test(size) ? Number(size) : Number.POSITIVE_INFINITY;
    total += bytes;
    if (total > MAX_TREE_BYTES)
      throw fail(cwd, "The expanded Git tree exceeds the handoff size limit.");
    return { mode, id, file: entry.slice(tab + 1) };
  });
}

function requirePaths(cwd: string, files: ReadonlyArray<string>) {
  return Effect.try({
    try: () => validatePaths(cwd, files),
    catch: (cause) => cause as GitCommandError,
  });
}

// Put new objects in an empty repository and take existing immutable objects
// via an alternate. Source index, refs and object storage are never written.
function quarantine(repo: Repository) {
  return Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      disk(repo.root, "Could not reserve temporary Git storage.", () =>
        fs.mkdtemp(path.join(tmpdir(), "synara-handoff-git-")),
      ),
      (directory) =>
        disk(repo.root, "Could not remove temporary Git storage.", () =>
          fs.rm(directory, { recursive: true, force: true }),
        ).pipe(Effect.ignore),
    );
    const empty = path.join(dir, "empty-config");
    const hooks = path.join(dir, "no-hooks");
    yield* disk(repo.root, "Could not prepare temporary Git storage.", async () => {
      await fs.writeFile(empty, "", { flag: "wx", mode: 0o600 });
      await fs.mkdir(hooks, { mode: 0o700 });
    });
    const isolated = isolatedGitEnvironment(empty);
    const privateRepo = path.join(dir, "repo");
    yield* runGit(
      dir,
      "Could not initialize temporary Git storage.",
      ["init", "--bare", "--template=", "--object-format=sha1", "--", privateRepo],
      { env: isolated },
    );
    yield* disk(repo.root, "Could not prepare Git attribute isolation.", () =>
      fs.mkdir(path.join(privateRepo, "info"), { recursive: true, mode: 0o700 }),
    );
    const env = {
      ...isolated,
      GIT_DIR: privateRepo,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(repo.objects),
    };
    return { dir, privateRepo, env, isolated, hooks };
  });
}
type Quarantine = Effect.Success<ReturnType<typeof quarantine>>;

function ancestry(cwd: string, base: string, head: string, env: NodeJS.ProcessEnv) {
  return runGit(
    cwd,
    "Could not verify the handoff's common Git history.",
    ["merge-base", "--is-ancestor", base, head],
    { env, allowNonZeroExit: true },
  ).pipe(
    Effect.flatMap(({ code }) =>
      code === 0
        ? Effect.void
        : Effect.fail(
            fail(cwd, "The selected checkouts do not share the verified Git base for handoff."),
          ),
    ),
  );
}

// The receiver offers recent local ancestors. If it has an unpublished HEAD,
// find the first offered commit the source can actually prove is an ancestor.
function chooseBase(repo: Repository, temp: Quarantine, candidates: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (candidates.length > MAX_BASE_CANDIDATES + 1 || candidates.some((id) => !COMMIT.test(id))) {
      return yield* fail(repo.root, "The destination supplied invalid Git base candidates.");
    }
    const refs = [...new Set(candidates)];
    const objects = yield* output(
      temp.privateRepo,
      "Could not read the offered Git bases.",
      ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      { env: temp.env, stdin: Buffer.from(refs.join("\n") + "\n") },
    );
    const commits = new Set(objects.split(/\r?\n/));
    for (const id of refs) {
      if (!commits.has(`${id} commit`)) continue;
      const base = yield* runGit(
        temp.privateRepo,
        "Could not compare the Git histories for handoff.",
        ["merge-base", id, repo.head],
        { env: temp.env, allowNonZeroExit: true },
      );
      const selected = oneLine(base.stdout);
      if (base.code === 0 && COMMIT.test(selected)) return selected;
    }
    return yield* fail(
      repo.root,
      "The source and destination checkouts have no known common Git base. Fetch matching history and retry.",
    );
  });
}

function readIndex(repo: Repository) {
  return Effect.gen(function* () {
    const staged = yield* output(repo.root, "Could not read the source Git index.", [
      "ls-files",
      "-v",
      "--stage",
      "-z",
    ]);
    const entries = yield* Effect.try({
      try: () =>
        nulList(staged).map((entry) => {
          const tab = entry.indexOf("\t");
          if (tab < 0 || !/^H (?:100644|100755|120000) [0-9a-f]{40} 0$/.test(entry.slice(0, tab))) {
            throw fail(
              repo.root,
              "Handoff does not support submodules, unresolved conflicts or sparse index entries.",
            );
          }
          return { record: entry.slice(2), file: entry.slice(tab + 1) };
        }),
      catch: (cause) => cause as GitCommandError,
    });
    const [visible, invisible, untracked] = yield* Effect.all(
      [
        output(repo.root, "Could not check the staged Git changes.", [
          "diff",
          "--cached",
          "--name-only",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--ita-visible-in-index",
          "-z",
          "HEAD",
          "--",
        ]),
        output(repo.root, "Could not check the staged Git changes.", [
          "diff",
          "--cached",
          "--name-only",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--ita-invisible-in-index",
          "-z",
          "HEAD",
          "--",
        ]),
        output(repo.root, "Could not list nonignored working-tree files.", [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
        ]),
      ],
      { concurrency: "unbounded" },
    );
    if (visible !== invisible) {
      return yield* fail(repo.root, "Stage or unstage intent-to-add files before handing off.");
    }
    const paths = [...new Set([...entries.map(({ file }) => file), ...nulList(untracked)])];
    yield* requirePaths(repo.root, paths);
    return { staged, untracked, entries, paths };
  });
}

// Read directory entries without following any leading symlink. A tracked file
// below a directory replaced by a symlink is missing from the working tree.
async function describeFiles(root: string, names: ReadonlyArray<string>, signal: AbortSignal) {
  const directories = new Map<string, boolean>();
  async function isDirectory(dir: string): Promise<boolean> {
    if (dir === root) return true;
    const known = directories.get(dir);
    if (known !== undefined) return known;
    const found =
      (await isDirectory(path.dirname(dir))) && (await lstatIfPresent(dir))?.isDirectory() === true;
    directories.set(dir, found);
    return found;
  }
  let bytes = 0;
  const present = [];
  for (const file of names) {
    signal.throwIfAborted();
    const absolute = path.join(root, file);
    if (!(await isDirectory(path.dirname(absolute)))) continue;
    const info = await lstatIfPresent(absolute);
    if (!info || info.isDirectory()) continue;
    if (!info.isFile() && !info.isSymbolicLink()) {
      throw new Error("Special files cannot be handed off.");
    }
    bytes += info.size;
    if (bytes > MAX_TREE_BYTES) throw new Error("Working-tree size exceeds the handoff limit.");
    present.push({
      file,
      size: info.size,
      mtime: info.mtimeMs,
      ctime: info.ctimeMs,
      mode: info.mode,
      ino: info.ino,
    });
  }
  return present;
}

function checkAttributes(cwd: string, names: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) {
  return Effect.gen(function* () {
    if (names.length === 0) return false;
    const unsafe = ["filter", "working-tree-encoding"];
    const conversions = env ? [] : ["text", "crlf", "eol", "ident"];
    const attributes = yield* output(
      cwd,
      "Could not check file attributes for handoff.",
      ["check-attr", ...(env ? ["--cached"] : []), "-z", "--stdin", ...unsafe, ...conversions],
      { stdin: nulBytes(names), ...(env ? { env } : {}) },
    );
    const fields = nulList(attributes);
    const active = (value: string) => value !== "unspecified" && value !== "unset";
    if (
      fields.length !== names.length * (unsafe.length + conversions.length) * 3 ||
      fields.some(
        (value, index) => index % 3 === 2 && unsafe.includes(fields[index - 1]!) && active(value),
      )
    ) {
      return yield* fail(
        cwd,
        "Handoff does not support Git LFS, custom filters or working-tree encoding attributes.",
      );
    }
    return fields.some(
      (value, index) =>
        index % 3 === 2 && conversions.includes(fields[index - 1]!) && active(value),
    );
  });
}

const rawGit = [
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.filemode=true",
  "-c",
  "core.symlinks=true",
];

// Reuse Git's source index stat cache for unchanged checkouts. Conversion or
// an unreadable split-index falls through to a raw working-tree capture.
function cleanWorkingTree(repo: Repository, temp: Quarantine) {
  return Effect.gen(function* () {
    const autocrlf = yield* runGit(
      repo.root,
      "Could not check the source line-ending configuration.",
      ["config", "--get", "core.autocrlf"],
      { allowNonZeroExit: true },
    );
    if (autocrlf.code !== 1 && !/^(?:false|no|off|0)$/i.test(oneLine(autocrlf.stdout)))
      return false;
    const index = oneLine(
      yield* output(repo.root, "Could not find the source Git index.", [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      ]),
    );
    const diff = yield* runGit(
      repo.root,
      "Could not check whether the source working tree is clean.",
      [...rawGit, "diff-files", "--name-only", "--no-ext-diff", "--no-textconv", "-z", "--"],
      {
        allowNonZeroExit: true,
        env: { ...temp.env, GIT_WORK_TREE: repo.root, GIT_INDEX_FILE: index },
      },
    );
    return diff.code === 0 && diff.stdout === "";
  });
}

const disableConversion = (repo: Repository, temp: Quarantine) =>
  disk(repo.root, "Could not isolate Git file conversion.", () =>
    fs.writeFile(
      path.join(temp.privateRepo, "info", "attributes"),
      "* -text -crlf -eol -ident -filter -working-tree-encoding\n",
      { mode: 0o600, flag: "wx" },
    ),
  );

function listTree(repo: Repository, temp: Quarantine, rev: string) {
  return output(
    temp.privateRepo,
    "Could not inspect a Git handoff tree.",
    ["ls-tree", "-r", "-l", "-z", rev],
    { env: temp.env },
  ).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        try: () => treeEntries(repo.root, text),
        catch: (cause) => cause as GitCommandError,
      }),
    ),
    Effect.tap((entries) =>
      requirePaths(
        repo.root,
        entries.map(({ file }) => file),
      ),
    ),
  );
}

// Compute package identity under an explicit read budget. The immutable
// artifact path is private to the server operation that owns the transport.
function digest(cwd: string, file: string) {
  return disk(cwd, "The Git handoff pack is missing, invalid or too large.", async (signal) => {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size < 32 || info.size > MAX_PACK_BYTES)
      throw new Error("Invalid pack");
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of createReadStream(file, { signal })) {
      bytes += chunk.length;
      if (bytes > MAX_PACK_BYTES) throw new Error("Pack size exceeded");
      hash.update(chunk);
    }
    if (bytes !== info.size) throw new Error("Pack size changed");
    return { bytes, sha256: hash.digest("hex") };
  });
}

// ─── Capture ────────────────────────────────────────────────────────────

export const captureRemoteHandoffGit = (input: {
  readonly cwd: string;
  readonly baseCommit: string;
  readonly baseCandidates?: ReadonlyArray<string>;
  readonly artifactPath: string;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const repo = yield* repository(input.cwd);
      const git = yield* GitCore;
      return yield* git.withMutation(
        repo.root,
        Effect.gen(function* () {
          const current = yield* readRemoteHandoffGitBase({ cwd: repo.root });
          if (current !== repo.head || !COMMIT.test(input.baseCommit)) {
            return yield* fail(repo.root, "The handoff base or source checkout changed.");
          }
          const temp = yield* quarantine(repo);
          const baseCommit = yield* chooseBase(repo, temp, [
            input.baseCommit,
            ...(input.baseCandidates ?? []),
          ]);
          yield* listTree(repo, temp, repo.head);
          const sourceIndex = yield* readIndex(repo);
          const conversions = yield* checkAttributes(repo.root, sourceIndex.paths);
          const clean =
            !sourceIndex.untracked && !conversions && (yield* cleanWorkingTree(repo, temp));
          const describe = () =>
            disk(repo.root, "Could not capture the source files within handoff limits.", (signal) =>
              describeFiles(repo.root, sourceIndex.paths, signal),
            );
          const before = clean ? [] : yield* describe();
          const sourceEnv = { ...temp.env, GIT_WORK_TREE: repo.root };
          const indexEnv = { ...sourceEnv, GIT_INDEX_FILE: path.join(temp.dir, "staged-index") };
          yield* runGit(
            repo.root,
            "Could not snapshot the staged Git changes.",
            ["update-index", "-z", "--index-info"],
            { env: indexEnv, stdin: nulBytes(sourceIndex.entries.map(({ record }) => record)) },
          );
          const worktreeEnv = {
            ...sourceEnv,
            GIT_INDEX_FILE: path.join(temp.dir, "working-index"),
          };
          if (before.length > 0) {
            yield* disableConversion(repo, temp);
            yield* runGit(
              repo.root,
              "Could not snapshot the source working-tree files.",
              [...rawGit, "add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"],
              { env: worktreeEnv, stdin: nulBytes(before.map(({ file }) => file)) },
            );
          }
          const [indexTree, worktreeTree, afterIndex, afterFiles, afterHead] = yield* Effect.all(
            [
              output(repo.root, "Could not snapshot the source index tree.", ["write-tree"], {
                env: indexEnv,
              }),
              clean
                ? Effect.succeed(null)
                : output(repo.root, "Could not snapshot the source working tree.", ["write-tree"], {
                    env: worktreeEnv,
                  }),
              readIndex(repo),
              clean ? Effect.succeed([]) : describe(),
              readRemoteHandoffGitBase({ cwd: repo.root }),
            ],
            { concurrency: "unbounded" },
          );
          if (
            sourceIndex.staged !== afterIndex.staged ||
            sourceIndex.untracked !== afterIndex.untracked ||
            JSON.stringify(before) !== JSON.stringify(afterFiles) ||
            repo.head !== afterHead ||
            (clean && !(yield* cleanWorkingTree(repo, temp)))
          ) {
            return yield* fail(
              repo.root,
              "The source checkout changed during capture. Retry after it settles.",
            );
          }
          yield* listTree(repo, temp, oneLine(worktreeTree ?? indexTree));
          const indexCommit = oneLine(
            yield* output(
              temp.privateRepo,
              "Could not snapshot the staged Git tree.",
              ["commit-tree", oneLine(indexTree), "-p", repo.head, "-m", "Synara handoff index"],
              { env: temp.env },
            ),
          );
          const worktreeCommit = oneLine(
            yield* output(
              temp.privateRepo,
              "Could not snapshot the Git worktree.",
              [
                "commit-tree",
                oneLine(worktreeTree ?? indexTree),
                "-p",
                indexCommit,
                "-m",
                "Synara handoff worktree",
              ],
              { env: temp.env },
            ),
          );
          const pack = path.join(temp.dir, "handoff.pack");
          yield* runGit(
            temp.privateRepo,
            "Could not create a Git pack within the handoff size limit.",
            ["pack-objects", "--stdout", "--revs", "--window=0", "--threads=1"],
            {
              env: temp.env,
              stdin: Buffer.from(`${worktreeCommit}\n^${baseCommit}\n`),
              stdoutFile: { path: pack, maxBytes: MAX_PACK_BYTES },
            },
          );
          const identity = yield* digest(repo.root, pack);
          yield* disk(repo.root, "Could not publish the captured Git pack.", () =>
            fs.copyFile(pack, input.artifactPath, fs.constants.COPYFILE_EXCL),
          );
          return {
            ...identity,
            baseCommit,
            headCommit: repo.head,
            indexCommit,
            worktreeCommit,
          } satisfies RemoteThreadHandoffGitArtifact;
        }),
      );
    }),
  );

// ─── Restore ────────────────────────────────────────────────────────────

type Marker = { token: string; artifact: RemoteThreadHandoffGitArtifact; signature: string };
type Reservation = { token: string; target: string; digest: string; device: string; inode: string };

const readLocalMarker = async (file: string): Promise<string> => {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > 4096) throw new Error("Invalid ownership marker");
  return fs.readFile(file, "utf8");
};

function installedGitDir(repo: Repository, target: string) {
  return Effect.gen(function* () {
    const identity = yield* disk(
      repo.root,
      "Could not verify the managed worktree path.",
      async () => {
        const info = await fs.lstat(target);
        if (!info.isDirectory() || (await fs.realpath(target)) !== target)
          throw new Error("Invalid worktree path");
        const dotGit = path.join(target, ".git");
        await readLocalMarker(dotGit);
        return dotGit;
      },
    );
    const gitDir = oneLine(
      yield* output(target, "Could not verify the linked Git worktree.", [
        "rev-parse",
        "--absolute-git-dir",
      ]),
    );
    return yield* disk(
      repo.root,
      "Could not verify the linked Git worktree ownership.",
      async () => {
        const resolved = await fs.realpath(gitDir);
        const worktrees = path.join(await fs.realpath(repo.commonDir), "worktrees");
        if (
          path.dirname(resolved) !== worktrees ||
          (await fs.realpath(
            path.resolve(resolved, oneLine(await readLocalMarker(path.join(resolved, "gitdir")))),
          )) !== identity
        ) {
          throw new Error("Unrelated worktree");
        }
        return resolved;
      },
    );
  });
}

function targetPath(repo: Repository, requested: string) {
  return disk(repo.root, "The managed worktree folder is unavailable.", async () => {
    if (!path.isAbsolute(requested)) throw new Error("Relative worktree path");
    const target = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
    const relative = path.relative(repo.root, target);
    if (
      !relative ||
      (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
    ) {
      throw new Error("Worktree path is inside the destination");
    }
    return target;
  });
}

// Include ignored additions and literal file bytes so cleanup cannot remove a
// worktree that someone has touched since installation.
function installedSignature(repo: Repository, target: string, gitDir: string) {
  return disk(
    repo.root,
    "Could not verify the installed Git worktree contents.",
    async (signal) => {
      const hash = createHash("sha256");
      let files = 0;
      let bytes = 0;
      const append = (value: string) => hash.update(JSON.stringify(value)).update("\0");
      const add = async (absolute: string, relative: string) => {
        signal.throwIfAborted();
        if (++files > MAX_FILES * 2) throw new Error("Too many files");
        const info = await fs.lstat(absolute);
        append(relative);
        if (info.isDirectory()) {
          append("directory");
          for (const entry of (await fs.readdir(absolute)).sort())
            await add(path.join(absolute, entry), path.join(relative, entry));
        } else if (info.isSymbolicLink()) {
          append("symlink");
          append(await fs.readlink(absolute));
        } else {
          bytes += info.size;
          if (!info.isFile() || bytes > MAX_TREE_BYTES) throw new Error("Unexpected file");
          append(`file ${info.mode & 0o111} ${info.size}`);
          for await (const chunk of createReadStream(absolute, { signal })) hash.update(chunk);
        }
      };
      await add(path.join(gitDir, "HEAD"), "HEAD");
      await add(path.join(gitDir, "index"), "index");
      for (const file of (await fs.readdir(target)).sort()) {
        if (file !== ".git") await add(path.join(target, file), file);
      }
      return hash.digest("hex");
    },
  );
}

const sameArtifact = (a: RemoteThreadHandoffGitArtifact, b: RemoteThreadHandoffGitArtifact) =>
  a.sha256 === b.sha256 &&
  a.bytes === b.bytes &&
  a.baseCommit === b.baseCommit &&
  a.headCommit === b.headCommit &&
  a.indexCommit === b.indexCommit &&
  a.worktreeCommit === b.worktreeCommit;

const readMarker = (repo: Repository, gitDir: string) =>
  disk(
    repo.root,
    "The target path already exists without a matching handoff installation.",
    async () => JSON.parse(await readLocalMarker(path.join(gitDir, MARKER))) as Marker,
  );

const reservationFile = (file: string) => file + ".install";

// A reservation is valid only for the exact directory the operation created.
// Once the completed marker exists, its stronger content signature takes over.
const readReservation = (
  repo: Repository,
  target: string,
  artifactPath: string | undefined,
  check: (reservation: Reservation) => boolean,
) =>
  artifactPath === undefined
    ? Effect.succeed(null)
    : disk(repo.root, "Could not verify the handoff reservation.", async () => {
        const reservation = JSON.parse(
          await readLocalMarker(reservationFile(artifactPath)),
        ) as Reservation;
        const info = await fs.lstat(target, { bigint: true });
        return reservation?.target === target &&
          typeof reservation.token === "string" &&
          check(reservation) &&
          info.isDirectory() &&
          String(info.dev) === reservation.device &&
          String(info.ino) === reservation.inode
          ? reservation
          : null;
      }).pipe(Effect.orElseSucceed(() => null));

const existingInstall = (repo: Repository, target: string) =>
  installedGitDir(repo, target).pipe(
    Effect.flatMap((gitDir) =>
      readMarker(repo, gitDir).pipe(Effect.map((marker) => ({ gitDir, marker }))),
    ),
    Effect.orElseSucceed(() => null),
  );

export const readRemoteHandoffGitOwnership = (input: {
  readonly cwd: string;
  readonly worktreePath: string;
  readonly artifact: RemoteThreadHandoffGitArtifact;
  readonly artifactPath?: string;
}) =>
  Effect.gen(function* () {
    const repo = yield* repository(input.cwd);
    const target = yield* targetPath(repo, input.worktreePath);
    const exists = yield* disk(repo.root, "Could not inspect the managed handoff path.", () =>
      lstatIfPresent(target),
    );
    if (!exists) return null;
    const installed = yield* existingInstall(repo, target);
    if (!installed) {
      const reservation = yield* readReservation(
        repo,
        target,
        input.artifactPath,
        ({ digest }) => digest === input.artifact.sha256,
      );
      return reservation?.token ?? null;
    }
    const { gitDir, marker } = installed;
    return marker?.artifact &&
      typeof marker.token === "string" &&
      sameArtifact(marker.artifact, input.artifact) &&
      marker.signature === (yield* installedSignature(repo, target, gitDir))
      ? marker.token
      : null;
  }).pipe(Effect.orElseSucceed(() => null));

const removeOwnedWorktree = (repo: Repository, target: string, hooks: string) =>
  runGit(repo.root, "Could not remove the incomplete managed handoff worktree.", [
    "-c",
    `core.hooksPath=${hooks}`,
    "worktree",
    "remove",
    "--force",
    "--",
    target,
  ]).pipe(Effect.asVoid);

const rollbackReservation = (repo: Repository, target: string, hooks: string) =>
  Effect.gen(function* () {
    const linked = yield* installedGitDir(repo, target).pipe(Effect.option);
    if (linked._tag === "Some") yield* removeOwnedWorktree(repo, target, hooks);
    else
      yield* disk(repo.root, "Could not remove the empty reserved worktree.", () =>
        fs.rmdir(target),
      );
  });

// Verify object IDs and exact synthetic parentage in quarantine before adding
// any objects or worktree metadata to the destination repository.
function verifyPack(
  repo: Repository,
  temp: Quarantine,
  file: string,
  artifact: RemoteThreadHandoffGitArtifact,
) {
  return Effect.gen(function* () {
    yield* runGit(
      temp.privateRepo,
      "The handoff pack failed Git object verification.",
      ["index-pack", "--stdin", "--strict", "--threads=1", `--max-input-size=${MAX_PACK_BYTES}`],
      { env: temp.env, stdin: { file } },
    );
    yield* ancestry(repo.root, artifact.baseCommit, artifact.headCommit, temp.env);
    const parentage = yield* output(
      temp.privateRepo,
      "Could not verify Git handoff snapshot ancestry.",
      [
        "rev-list",
        "--no-walk=unsorted",
        "--parents",
        artifact.worktreeCommit,
        artifact.indexCommit,
      ],
      { env: temp.env },
    );
    const expected = `${artifact.worktreeCommit} ${artifact.indexCommit}\n${artifact.indexCommit} ${artifact.headCommit}\n`;
    if (parentage !== expected)
      return yield* fail(repo.root, "The handoff snapshot does not match its Git metadata.");
    const trees = yield* Effect.all(
      [
        listTree(repo, temp, artifact.headCommit),
        listTree(repo, temp, artifact.indexCommit),
        listTree(repo, temp, artifact.worktreeCommit),
      ],
      { concurrency: "unbounded" },
    );
    const stage = path.join(temp.dir, "verified-stage");
    const worktreeIndex = path.join(temp.dir, "verified-working-index");
    yield* runGit(
      temp.privateRepo,
      "Could not load the staged handoff tree.",
      ["read-tree", artifact.indexCommit],
      { env: { ...temp.env, GIT_INDEX_FILE: stage } },
    );
    const worktreeEnv = { ...temp.env, GIT_INDEX_FILE: worktreeIndex };
    yield* runGit(
      temp.privateRepo,
      "Could not load the handoff working tree.",
      ["read-tree", artifact.worktreeCommit],
      { env: worktreeEnv },
    );
    yield* checkAttributes(
      temp.privateRepo,
      trees[2].map(({ file: name }) => name),
      worktreeEnv,
    );
    return { stage, worktreeEnv };
  });
}

export const restoreRemoteHandoffGit = (input: {
  readonly cwd: string;
  readonly artifactPath: string;
  readonly artifact: RemoteThreadHandoffGitArtifact;
  readonly worktreePath: string;
  readonly expectedDestinationHead?: string;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const repo = yield* repository(input.cwd);
      const git = yield* GitCore;
      const { artifact } = input;
      if (
        !COMMIT.test(artifact.baseCommit) ||
        !COMMIT.test(artifact.headCommit) ||
        !COMMIT.test(artifact.indexCommit) ||
        !COMMIT.test(artifact.worktreeCommit) ||
        !SHA256.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.bytes) ||
        artifact.bytes < 32 ||
        artifact.bytes > MAX_PACK_BYTES
      ) {
        return yield* fail(repo.root, "The Git handoff metadata is invalid.");
      }
      const target = yield* targetPath(repo, input.worktreePath);
      return yield* git.withMutation(
        repo.root,
        Effect.gen(function* () {
          const existing = yield* disk(
            repo.root,
            "Could not inspect the managed handoff path.",
            () => lstatIfPresent(target),
          );
          if (existing) {
            const installed = yield* existingInstall(repo, target);
            if (installed) {
              const { gitDir, marker } = installed;
              if (
                !marker?.artifact ||
                !sameArtifact(marker.artifact, artifact) ||
                marker.signature !== (yield* installedSignature(repo, target, gitDir))
              ) {
                return yield* fail(
                  repo.root,
                  "The managed worktree path already exists with different content.",
                );
              }
              return {
                worktreePath: target,
                headCommit: artifact.headCommit,
                ownership: marker.token,
              };
            }
            const reservation = yield* readReservation(
              repo,
              target,
              input.artifactPath,
              ({ digest }) => digest === artifact.sha256,
            );
            if (!reservation) {
              return yield* fail(
                repo.root,
                "The managed worktree path already exists without matching handoff ownership.",
              );
            }
            const temp = yield* quarantine(repo);
            yield* rollbackReservation(repo, target, temp.hooks);
          }
          const current = yield* readRemoteHandoffGitBase({ cwd: repo.root });
          const expectedHead = input.expectedDestinationHead ?? artifact.baseCommit;
          if (current !== expectedHead) {
            return yield* fail(
              repo.root,
              "The destination checkout moved after handoff preflight. Retry with a new operation.",
            );
          }
          const temp = yield* quarantine(repo);
          yield* ancestry(repo.root, artifact.baseCommit, current, temp.env);
          const pack = path.join(temp.dir, "incoming.pack");
          yield* disk(
            repo.root,
            "Could not prepare the bounded Git pack for verification.",
            async (signal) => {
              const destination = await fs.open(pack, "wx", 0o600);
              try {
                let received = 0;
                for await (const chunk of createReadStream(input.artifactPath, { signal })) {
                  received += chunk.length;
                  if (received > artifact.bytes) throw new Error("Pack size exceeded");
                  await destination.writeFile(chunk);
                }
              } finally {
                await destination.close();
              }
            },
          );
          const actual = yield* digest(repo.root, pack);
          if (actual.bytes !== artifact.bytes || actual.sha256 !== artifact.sha256) {
            return yield* fail(repo.root, "The Git handoff pack does not match its checksum.");
          }
          const verified = yield* verifyPack(repo, temp, pack, artifact);
          yield* disableConversion(repo, temp);

          // Index verified content under its own Git pack name. No destination
          // branch or working-tree index is updated by this operation.
          yield* runGit(
            temp.privateRepo,
            "Could not store the verified Git handoff objects.",
            [
              "index-pack",
              "--stdin",
              "--strict",
              "--threads=1",
              `--max-input-size=${MAX_PACK_BYTES}`,
            ],
            {
              env: {
                ...temp.env,
                GIT_OBJECT_DIRECTORY: repo.objects,
                GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
              },
              stdin: { file: pack },
            },
          );
          if ((yield* readRemoteHandoffGitBase({ cwd: repo.root })) !== expectedHead) {
            return yield* fail(
              repo.root,
              "The destination checkout moved before the handoff was installed.",
            );
          }

          // Reserve exclusively before Git sees the path. On failure check the
          // Git backlink and directory identity before removing anything.
          return yield* Effect.acquireUseRelease(
            disk(
              repo.root,
              "The managed handoff path already exists or could not be reserved.",
              async () => {
                await fs.rm(reservationFile(input.artifactPath), { force: true });
                await fs.mkdir(target, { mode: 0o700 });
                try {
                  const info = await fs.lstat(target, { bigint: true });
                  const reservation = {
                    token: randomUUID(),
                    target,
                    digest: artifact.sha256,
                    device: String(info.dev),
                    inode: String(info.ino),
                  } satisfies Reservation;
                  await fs.writeFile(
                    reservationFile(input.artifactPath),
                    JSON.stringify(reservation),
                    {
                      flag: "wx",
                      mode: 0o600,
                      flush: true,
                    },
                  );
                  return reservation;
                } catch (cause) {
                  await fs.rmdir(target).catch(() => undefined);
                  throw cause;
                }
              },
            ),
            (reservation) =>
              Effect.gen(function* () {
                yield* runGit(
                  repo.root,
                  "Could not create a fresh managed handoff worktree.",
                  [
                    "-c",
                    `core.hooksPath=${temp.hooks}`,
                    "-c",
                    "worktree.useRelativePaths=false",
                    "worktree",
                    "add",
                    "--detach",
                    "--no-checkout",
                    "--no-guess-remote",
                    "--",
                    target,
                    artifact.headCommit,
                  ],
                  { env: temp.isolated },
                );
                const gitDir = yield* installedGitDir(repo, target);
                yield* runGit(
                  temp.dir,
                  "Could not materialize the Git handoff files.",
                  [
                    ...rawGit,
                    "checkout-index",
                    "--all",
                    `--prefix=${target.split(path.sep).join("/")}/`,
                  ],
                  { env: { ...verified.worktreeEnv, GIT_WORK_TREE: temp.dir } },
                );
                yield* disk(repo.root, "Could not install the staged Git index.", () =>
                  fs.copyFile(
                    verified.stage,
                    path.join(gitDir, "index"),
                    fs.constants.COPYFILE_EXCL,
                  ),
                );
                const marker = {
                  token: reservation.token,
                  artifact,
                  signature: yield* installedSignature(repo, target, gitDir),
                } satisfies Marker;
                yield* disk(repo.root, "Could not record managed handoff worktree ownership.", () =>
                  fs.writeFile(path.join(gitDir, MARKER), JSON.stringify(marker), {
                    flag: "wx",
                    mode: 0o600,
                    flush: true,
                  }),
                );
                yield* disk(
                  repo.root,
                  "Could not finalize managed handoff worktree ownership.",
                  () => fs.unlink(reservationFile(input.artifactPath)),
                );
                return {
                  worktreePath: target,
                  headCommit: artifact.headCommit,
                  ownership: marker.token,
                };
              }),
            (reservation, exit) =>
              exit._tag === "Success"
                ? Effect.void
                : Effect.gen(function* () {
                    const owned = yield* readReservation(
                      repo,
                      target,
                      input.artifactPath,
                      ({ token }) => token === reservation.token,
                    );
                    if (!owned) return;
                    yield* rollbackReservation(repo, target, temp.hooks);
                    yield* disk(repo.root, "Could not remove the handoff reservation.", () =>
                      fs.rm(reservationFile(input.artifactPath), { force: true }),
                    );
                  }).pipe(Effect.catch((error) => Effect.logWarning(error.detail))),
          );
        }),
      );
    }),
  );

export const cleanupRemoteHandoffGit = (input: {
  readonly cwd: string;
  readonly worktreePath: string;
  readonly ownership: string;
  readonly artifactPath?: string;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const repo = yield* repository(input.cwd);
      const git = yield* GitCore;
      const target = yield* targetPath(repo, input.worktreePath);
      yield* git.withMutation(
        repo.root,
        Effect.gen(function* () {
          const existing = yield* disk(
            repo.root,
            "Could not inspect the managed handoff path.",
            () => lstatIfPresent(target),
          );
          if (!existing) return;
          const installed = yield* existingInstall(repo, target);
          if (!installed) {
            const reservation = yield* readReservation(
              repo,
              target,
              input.artifactPath,
              ({ token }) => token === input.ownership,
            );
            if (!reservation)
              return yield* fail(
                repo.root,
                "The handoff worktree ownership could not be verified.",
              );
            const temp = yield* quarantine(repo);
            yield* rollbackReservation(repo, target, temp.hooks);
            return;
          }
          const { gitDir, marker } = installed;
          if (
            marker?.token !== input.ownership ||
            marker.signature !== (yield* installedSignature(repo, target, gitDir))
          ) {
            return yield* fail(
              repo.root,
              "The handoff worktree has changed and could not be safely removed.",
            );
          }
          const temp = yield* quarantine(repo);
          yield* removeOwnedWorktree(repo, target, temp.hooks);
        }),
      );
    }),
  );
