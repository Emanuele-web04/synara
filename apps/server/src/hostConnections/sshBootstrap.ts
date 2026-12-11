import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Readable } from "node:stream";
import { Schema } from "effect";
import { WsRpcError, type RemoteAccessResult, type SshProbeProblem } from "@synara/contracts";
import { sshRuntimeArch } from "@synara/shared/sshRuntime";
import { quoteExternalMcpShellArgument } from "../externalMcp/shell";
import { ensureLocalSshRuntime } from "./sshRuntime";
import { collectSsh, spawnSsh, type SshRoute } from "./sshTransport";

const FRAME = "SYNARA_SSH_V1 ";

// Every action runs a runtime a desktop copied over SSH; the host's own Node/npm are unused.
// A login shell keeps the PATH the user's provider CLIs (claude, codex) are installed on.
// "ensure" prefers the caller's version and falls back to the one saved with the route, and
// never restarts a server that is already running: that would stop its agents' work.
function withHostLock(timeout: number, body: string): string {
  return `set -eu
umask 077
root="$HOME/.synara-ssh/$1"
mkdir -p "$root"
body=${quoteExternalMcpShellArgument(body)}
case "$(uname -s)" in
  Linux) exec 9>"$root/bootstrap.lock"; flock -w ${timeout} -x 9; exec sh -c "$body" synara-ssh "$@" ;;
  Darwin) exec lockf -k -t ${timeout} "$root/bootstrap.lock" sh -c "$body" synara-ssh "$@" ;;
  *) exit 78 ;;
esac`;
}

export const startHostScript = withHostLock(
  15,
  String.raw`
set -eu
umask 077
scope=$1
version=$2
port=$3
action=$4
fallback=$version
[ $# -ge 5 ] && [ -n "$5" ] && fallback=$5

root="$HOME/.synara-ssh/$scope"
state="$root/state"
mkdir -p "$state"

installed() {
  r="$root/runtime/$1"
  [ -f "$r/installed" ] && [ -x "$r/node/bin/node" ] && [ -f "$r/cli/dist/index.mjs" ]
}
if installed "$version"; then
  use=$version
elif { [ "$action" = ensure ] || [ "$action" = rotate ]; } && installed "$fallback"; then
  use=$fallback
else
  exit 79
fi

# restart: stop the server this script started (its pid file, checked against the process's
# command line so a reused pid is never signalled), then start the requested version.
if [ "$action" = restart ]; then
  old=$(head -n 1 "$root/server.pid" 2>/dev/null || true)
  case "$old" in ''|*[!0-9]*) old= ;; esac
  previous=$(head -n 1 "$root/server.version" 2>/dev/null || true)
  owns_server() {
    [ -n "$old" ] && [ -n "$previous" ] || return 1
    binary="$root/runtime/$previous"
    case "$(ps -ww -p "$old" -o command= 2>/dev/null)" in
      "$binary/node/bin/node $binary/cli/dist/index.mjs --home-dir $state --host 127.0.0.1 "*) return 0 ;;
      *) return 1 ;;
    esac
  }
  if owns_server; then
    kill "$old" 2>/dev/null || true
    for attempt in $(seq 1 20); do
      owns_server || break
      sleep 1
    done
    if owns_server; then kill -9 "$old"; fi
  fi
  rm -f "$root/server.pid" "$root/server.version"
  action=ensure
fi
runtime="$root/runtime/$use"
node="$runtime/node/bin/node"
cli="$runtime/cli/dist/index.mjs"
export PATH="$runtime/node/bin:$PATH"
touch "$runtime/last-used"

export SYNARA_REMOTE_CONNECTIONS=1
# ADR 0017: the host trusts SSH. The desktop proves itself with this capability, which only the
# SSH user can read; it is separate from the host's own local owner token.
export SYNARA_SSH_TRUSTED_HOST=1
export SYNARA_SSH_CAPABILITY_FILE="$root/ssh-capability"
new_secret() {
  "$node" -e 'require("node:fs").writeFileSync(process.argv[1], require("node:crypto").randomBytes(32).toString("base64url"), { mode: 0o600 })' "$1"
}
if [ "$action" = rotate ]; then
  rm -f "$SYNARA_SSH_CAPABILITY_FILE"
  new_secret "$SYNARA_SSH_CAPABILITY_FILE"
  printf 'SYNARA_SSH_V1 true\n'
  exit 0
fi
[ -s "$SYNARA_SSH_CAPABILITY_FILE" ] || new_secret "$SYNARA_SSH_CAPABILITY_FILE"

[ -s "$root/local-auth" ] || new_secret "$root/local-auth"
export SYNARA_AUTH_TOKEN="$(cat "$root/local-auth")"

ready() {
  "$node" "$cli" --home-dir "$state" server status --json >/dev/null 2>&1
}
if ! ready; then
  cd "$HOME"
  # An existing desktop can own its default port on IPv4 even if an IPv6 probe succeeds.
  # Keep the host's private HTTP listener separate from its forwarded SSH port.
  local_port=$("$node" -e '
    const net = require("node:net");
    const reserve = () => {
      const probe = net.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const port = probe.address().port;
        probe.close(() => port === Number(process.argv[1]) ? reserve() : console.log(port));
      });
    };
    reserve();' "$port")
  nohup "$node" "$cli" --home-dir "$state" --host 127.0.0.1 --port "$local_port" --no-browser \
    --no-auto-bootstrap-project-from-cwd --ssh-forward-port "$port" \
    </dev/null >>"$root/server.log" 2>&1 9>&- &
  pid=$!
  printf '%s\n' "$use" >"$root/server.version"
  printf '%s\n' "$pid" >"$root/server.pid"
  for attempt in $(seq 1 25); do
    ready && break
    kill -0 "$pid" 2>/dev/null || exit 80
    sleep 1
  done
  ready || exit 80
fi
forward_ready() {
  "$node" -e 'fetch("http://127.0.0.1:" + process.argv[1] + "/health", { signal: AbortSignal.timeout(2000) }).then(response => { process.exitCode = response.ok ? 0 : 1 }, () => { process.exitCode = 1 })' "$port"
}
for attempt in $(seq 1 15); do
  forward_ready && break
  sleep 1
done
forward_ready || exit 80
running=$(head -n 1 "$root/server.version" 2>/dev/null || true)
case "$running" in *[!0-9A-Za-z.-]*) running= ;; esac
[ -n "$running" ] && [ -d "$root/runtime/$running" ] && touch "$root/runtime/$running/last-used"
installed "$version" && preferred=true || preferred=false
printf 'SYNARA_SSH_V1 {"running":"%s","preferredInstalled":%s,"platform":"%s"}\n' "$running" "$preferred" "$(uname -s | tr A-Z a-z)"
`,
);

// Unpacks the archive streamed on stdin into a private staging folder, checks that its Node
// runs here, then swaps it in. Other versions are removed only after 14 days without use
// (every start touches last-used) and never while the running server came from them.
export const installRuntimeScript = withHostLock(
  60,
  String.raw`
set -eu
umask 077
scope=$1
version=$2

root="$HOME/.synara-ssh/$scope"
mkdir -p "$root/runtime"

target="$root/runtime/$version"
if [ -f "$target/installed" ]; then
  cat >/dev/null
  printf 'SYNARA_SSH_V1 true\n'
  exit 0
fi
incoming=$(mktemp -d "$root/runtime/.incoming.XXXXXX")
trap 'rm -rf "$incoming"' EXIT
tar --no-same-owner -xzf - -C "$incoming"
"$incoming/node/bin/node" -e 0 >/dev/null 2>&1 || exit 82
rm -rf "$target"
mv "$incoming" "$target"
trap - EXIT
touch "$target/installed" "$target/last-used"
running=$(head -n 1 "$root/server.version" 2>/dev/null || true)
# Without a record of the running version, any old version could be in use: keep them all.
[ -n "$running" ] || { printf 'SYNARA_SSH_V1 true\n'; exit 0; }
for dir in "$root"/runtime/*; do
  [ -d "$dir" ] || continue
  old=$(basename "$dir")
  [ "$old" = "$version" ] || [ "$old" = "$running" ] && continue
  if [ ! -e "$dir/last-used" ] || [ -n "$(find "$dir/last-used" -mtime +14 2>/dev/null)" ]; then
    rm -rf "$dir"
  fi
done
printf 'SYNARA_SSH_V1 true\n'
`,
);

/** Slow uplinks need time: the archive is copied once per version. */
export const SSH_RUNTIME_UPLOAD_TIMEOUT_MS = 55 * 60_000;

const EXIT_MESSAGES: Readonly<Record<number, string>> = {
  78: "The SSH host needs macOS or Linux.",
  79: "The Synara runtime isn’t installed on the SSH host. Add the host again.",
  80: "The Synara runtime did not become ready on the SSH host.",
  81: "This Synara runtime does not support SSH setup.",
  82: "The Synara runtime can’t run on this host. Check that the host supports the bundled Node runtime.",
  255: "Could not connect with OpenSSH. Check the alias, authentication and known host key in your terminal.",
};

/** Stream this desktop's runtime archive to the host and install it for the SSH user. */
export async function uploadSshRuntime(
  route: SshRoute,
  scopeKey: string,
  archive: string,
  signal: AbortSignal,
  onProgress?: (doneBytes: number, totalBytes: number) => void,
): Promise<void> {
  const { size } = await stat(archive);
  const source = createReadStream(archive);
  let sent = 0;
  if (onProgress)
    source.on("data", (chunk) => {
      sent += chunk.length;
      onProgress(sent, size);
    });
  const result = await runSshScript(
    route,
    installRuntimeScript,
    [scopeKey, route.version],
    source,
    SSH_RUNTIME_UPLOAD_TIMEOUT_MS,
    signal,
  );
  if (result !== true)
    throw new WsRpcError({ message: "The SSH host did not install the runtime." });
}

function runSshScript(
  route: SshRoute,
  script: string,
  args: readonly string[],
  stdin: string | Readable,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<unknown> {
  const command = ["sh", "-lc", script, "synara-ssh", ...args]
    .map(quoteExternalMcpShellArgument)
    .join(" ");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  deadline.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawnSsh(route.alias, [], command);
    let stdout = "";
    const abort = () => child.kill();
    const error = (message: string) => new WsRpcError({ message });
    deadline.addEventListener("abort", abort, { once: true });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.once("error", () => reject(error("Could not start OpenSSH.")));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 32_768) {
        child.kill();
        reject(error("Unexpected output from the SSH host."));
      }
    });
    child.once("close", (code) => {
      deadline.removeEventListener("abort", abort);
      // A host that exits before reading all of stdin leaves the source paused and open.
      if (typeof stdin !== "string") stdin.destroy();
      if (deadline.aborted) {
        reject(error("SSH setup was cancelled or timed out."));
        return;
      }
      if (code !== 0) {
        const message =
          (code !== null && EXIT_MESSAGES[code]) ||
          "Could not start the Synara runtime on the SSH host.";
        reject(error(message));
        return;
      }
      try {
        const frames = stdout.split(/\r?\n/).filter((line) => line.startsWith(FRAME));
        if (frames.length !== 1) throw new Error();
        resolve(JSON.parse(frames[0]!.slice(FRAME.length)));
      } catch {
        reject(error("The SSH host returned an incompatible runtime response."));
      }
    });
    if (deadline.aborted) abort();
    if (typeof stdin === "string") child.stdin.end(stdin);
    else {
      stdin.once("error", () => child.kill());
      stdin.pipe(child.stdin);
    }
  });
}

const EnsureResult = Schema.Struct({
  running: Schema.String,
  preferredInstalled: Schema.Boolean,
  platform: Schema.Literals(["darwin", "linux"]),
});
export type SshEnsureResult = typeof EnsureResult.Type;

function runStartScript(
  route: SshRoute,
  scopeKey: string,
  preferredVersion: string,
  action: "ensure" | "restart" | "rotate",
  signal: AbortSignal,
): Promise<SshEnsureResult> {
  return runSshScript(
    route,
    startHostScript,
    [scopeKey, preferredVersion, String(route.port), action, route.version],
    "",
    action === "restart" ? 90_000 : 60_000,
    signal,
  ).then(
    (result) => Schema.decodeUnknownSync(EnsureResult)(result),
    (cause: unknown) => {
      if (cause instanceof WsRpcError) throw cause;
      throw new Error("The runtime did not start on the SSH host.", { cause });
    },
  );
}

/** Stop the host's server and start `preferredVersion`. Running agents on the host stop. */
export function restartSshHost(
  route: SshRoute,
  scopeKey: string,
  preferredVersion: string,
  signal: AbortSignal,
): Promise<SshEnsureResult> {
  return runStartScript(route, scopeKey, preferredVersion, "restart", signal);
}

/**
 * Start (or reuse) the host's server, preferring `preferredVersion` when it is installed and
 * falling back to the route's version. Reports whether the preferred version is installed so
 * the caller can copy it for the next start.
 */
export function ensureSshHost(
  route: SshRoute,
  scopeKey: string,
  preferredVersion: string,
  signal: AbortSignal,
): Promise<SshEnsureResult> {
  return runStartScript(route, scopeKey, preferredVersion, "ensure", signal);
}

const probeScript = String.raw`
scope=$1
version=$2
say() { printf 'SYNARA_SSH_PROBE %s=%s\n' "$1" "$2"; }
system=$(uname -s 2>/dev/null)
say system "$system"
say arch "$(uname -m 2>/dev/null)"
case "$system" in
  Darwin) lock=lockf; say os "macOS $(sw_vers -productVersion)" ;;
  *) lock=flock; say libc "$(getconf GNU_LIBC_VERSION 2>/dev/null)"
     [ -r /etc/os-release ] && say os "$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release | tr -d '"' | head -n 1)" ;;
esac
for tool in tar gzip "$lock" mktemp; do
  command -v "$tool" >/dev/null 2>&1 && say "$tool" yes || say "$tool" no
done
[ -f "$HOME/.synara-ssh/$scope/runtime/$version/installed" ] && say installed yes || say installed no
exit 0
`;

const PROBE_LINE =
  /^SYNARA_SSH_PROBE (system|arch|libc|os|tar|gzip|flock|lockf|mktemp|installed)=(.*)$/;
/** The runtime's node-pty is built against Debian 11's glibc. */
const MIN_GLIBC: readonly [number, number] = [2, 31];

/** `getconf GNU_LIBC_VERSION` prints "glibc 2.36"; musl and others print nothing. */
export function glibcSupported(report: string | undefined): boolean {
  const match = /^glibc (\d+)\.(\d+)/.exec(report?.trim() ?? "");
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MIN_GLIBC[0] || (major === MIN_GLIBC[0] && minor >= MIN_GLIBC[1]);
}

/** Map an OpenSSH failure to the one fix the user can apply. Diagnostics stay on this machine. */
export function classifySshFailure(stderr: string): SshProbeProblem {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for .* has changed/i.test(stderr))
    return "host-key-changed";
  if (/Host key verification failed|No \S+ host key is known/i.test(stderr))
    return "host-key-unknown";
  if (/Permission denied|Too many authentication failures/i.test(stderr)) return "auth";
  return "unreachable";
}

/** Read-only check that the host is reachable and can run the bundled Synara runtime. */
export async function probeSshHost(
  route: SshRoute,
  scopeKey: string,
  signal: AbortSignal,
): Promise<Extract<RemoteAccessResult, { kind: "ssh-probe" }>> {
  const command = ["sh", "-lc", probeScript, "synara-ssh-probe", scopeKey, route.version]
    .map(quoteExternalMcpShellArgument)
    .join(" ");
  const result = await collectSsh(route.alias, [], command, { signal, timeoutMs: 20_000 });
  // OpenSSH reserves 255 for its own failures; anything else came from the host's shell.
  if (result.code === 255) return { kind: "ssh-probe", problem: classifySshFailure(result.stderr) };
  const values = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = PROBE_LINE.exec(line.trim());
    if (match && !values.has(match[1]!)) values.set(match[1]!, match[2]!.trim().slice(0, 64));
  }
  if (result.code !== 0 || !values.has("system"))
    throw new WsRpcError({
      message: "The SSH host’s login shell failed before Synara could check it.",
    });
  const facts = {
    ...(values.get("system") ? { system: values.get("system")! } : {}),
    ...(values.get("arch") ? { arch: values.get("arch")! } : {}),
    ...(values.get("os") ? { osName: values.get("os")! } : {}),
    ...(values.get("libc") ? { libc: values.get("libc")! } : {}),
    installed: values.get("installed") === "yes",
  };
  if (facts.system !== "Linux" && facts.system !== "Darwin")
    return { kind: "ssh-probe", problem: "unsupported-os", ...facts };
  if (!sshRuntimeArch(values.get("arch") ?? ""))
    return { kind: "ssh-probe", problem: "unsupported-arch", ...facts };
  if (facts.system === "Linux" && !glibcSupported(facts.libc))
    return { kind: "ssh-probe", problem: "unsupported-libc", ...facts };
  const missing = ["tar", "gzip", facts.system === "Darwin" ? "lockf" : "flock", "mktemp"].filter(
    (tool) => values.get(tool) !== "yes",
  );
  return missing.length > 0
    ? { kind: "ssh-probe", problem: "missing-tools", missing, ...facts }
    : { kind: "ssh-probe", ...facts };
}

export type SshRuntimeCopyPhase = "download" | "copy";

/**
 * Make sure the host has this route's runtime version: probe it, download the verified
 * archive once on this desktop, and stream it over SSH. Safe to cancel; nothing is linked.
 */
export async function copySshRuntime(options: {
  readonly route: SshRoute;
  readonly scopeKey: string;
  readonly stateDir: string;
  readonly signal: AbortSignal;
  readonly onProgress?: (
    phase: SshRuntimeCopyPhase,
    doneBytes: number,
    totalBytes: number | undefined,
  ) => void;
}): Promise<void> {
  const { route, scopeKey, signal, onProgress } = options;
  const probe = await probeSshHost(route, scopeKey, signal);
  if (probe.problem)
    throw new WsRpcError({ message: "Check the SSH host again before setting it up." });
  if (probe.installed) return;
  const arch = sshRuntimeArch(probe.arch ?? "");
  if (!arch) throw new WsRpcError({ message: "The SSH host’s CPU is not supported." });
  onProgress?.("download", 0, undefined);
  const archive = await ensureLocalSshRuntime({
    stateDir: options.stateDir,
    version: route.version,
    arch,
    platform: probe.system === "Darwin" ? "darwin" : "linux",
    signal,
    ...(onProgress ? { onProgress: (done, total) => onProgress("download", done, total) } : {}),
  });
  onProgress?.("copy", 0, undefined);
  await uploadSshRuntime(
    route,
    scopeKey,
    archive,
    signal,
    onProgress ? (done, total) => onProgress("copy", done, total) : undefined,
  );
}

/** Replace the host's SSH capability so a copy read before now stops working. */
export async function rotateSshCapability(
  route: SshRoute,
  scopeKey: string,
  signal: AbortSignal,
): Promise<void> {
  const result = await runSshScript(
    route,
    startHostScript,
    [scopeKey, route.version, String(route.port), "rotate", route.version],
    "",
    60_000,
    signal,
  );
  if (result !== true) throw new WsRpcError({ message: "The SSH host did not rotate its key." });
}

const readCapabilityScript = String.raw`
set -eu
file="$HOME/.synara-ssh/$1/ssh-capability"
[ -s "$file" ] || exit 79
printf 'SYNARA_SSH_V1 "%s"\n' "$(head -n 1 "$file")"
`;

/** Read the host's SSH capability over the verified SSH connection. Kept in memory only. */
export async function readSshCapability(
  route: SshRoute,
  scopeKey: string,
  signal: AbortSignal,
): Promise<string> {
  const value = await runSshScript(route, readCapabilityScript, [scopeKey], "", 30_000, signal);
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(value))
    throw new WsRpcError({ message: "The SSH host returned an unusable session key." });
  return value;
}
