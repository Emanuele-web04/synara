import type { CodeModeHostFunctionInfo } from "@synara/contracts";

export const CODE_MODE_HOST_FUNCTIONS: ReadonlyArray<CodeModeHostFunctionInfo> = [
  {
    name: "files.read",
    policy: "read-only",
    signature:
      "await files.read(path: string): Promise<{ path, contents, bytes, truncated, version }>",
    description:
      "Read a UTF-8 text file. Paths are relative to the run's workspace and cannot leave it. `version` identifies this exact content for a guarded write.",
  },
  {
    name: "files.write",
    policy: "mutating",
    signature:
      "await files.write(path: string, contents: string, { expectedVersion? } = {}): Promise<{ path, bytes }>",
    description:
      "Write a UTF-8 text file, creating parent folders. Pass the `version` a read returned as `expectedVersion` to refuse the write if the file changed meanwhile (kind `Conflict`). Asks for approval once per call.",
  },
  {
    name: "files.list",
    policy: "read-only",
    signature:
      "await files.list(path = '.'): Promise<Array<{ name, kind: 'file' | 'directory', bytes }>>",
    description: "List one folder inside the workspace. Not recursive.",
  },
  {
    name: "git.status",
    policy: "read-only",
    signature: "await git.status(): Promise<{ branch, porcelain, clean }>",
    description: "The workspace's branch and porcelain status (the same view the Git panel shows).",
  },
  {
    name: "git.diff",
    policy: "read-only",
    signature: "await git.diff(options = {}): Promise<{ diff, stat? }>",
    description:
      "The working-tree diff, or its stat summary with { stat: true }; { staged: true } diffs the index.",
  },
  {
    name: "terminal.run",
    policy: "mutating",
    signature:
      "await terminal.run(command: string, options = {}): Promise<{ command, exitCode, stdout, stderr, timedOut }>",
    description:
      "Run a command with a full shell as the server user. Not sandboxed: the workspace is only the default directory, so the command can read anything that user can. The approval card is the boundary. The command is a durable job: it keeps running (and its output is kept) across a server restart.",
  },
  {
    name: "threads.list",
    policy: "read-only",
    signature: "await threads.list(): Promise<Array<{ id, title, status, updatedAt }>>",
    description: "Recent threads in this workspace, newest first.",
  },
  {
    name: "threads.get",
    policy: "read-only",
    signature:
      "await threads.get(threadId: string): Promise<{ id, title, status, messageCount } | null>",
    description: "One thread's shell and message count.",
  },
  {
    name: "threads.create",
    policy: "mutating",
    signature: "await threads.create(title: string): Promise<{ id, title }>",
    description: "Create an empty thread. Asks for approval once per call.",
  },
];
