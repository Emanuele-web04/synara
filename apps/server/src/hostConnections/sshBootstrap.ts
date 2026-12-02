import { Schema } from "effect";
import { EnvironmentId, RemotePairingBundle, WsRpcError } from "@synara/contracts";
import { quoteExternalMcpShellArgument } from "../externalMcp/shell";
import { SshHostDescriptor, type SshHostInput } from "./sshHost";
import { spawnSsh, type SshRoute } from "./sshTransport";

type BootstrapAction = "describe" | "enroll" | "invite" | "ensure";
const FRAME = "SYNARA_SSH_V1 ";

const startHostScript = String.raw`
set -eu
umask 077
scope=$1
version=$2
port=$3
action=$4

if [ "$(uname -s)" != Linux ] || ! command -v node >/dev/null ||
   ! node -e 'process.exit(process.versions.node.startsWith("24.") ? 0 : 1)' ||
   ! command -v npm >/dev/null || ! command -v flock >/dev/null; then
  exit 78
fi

root="$HOME/.synara-ssh/$scope"
state="$root/state"
prefix="$root/cli/$version"
cli="$prefix/node_modules/@synara/cli/dist/index.mjs"
mkdir -p "$state"
exec 9>"$root/bootstrap.lock"
flock -w 15 -x 9

if [ ! -f "$cli" ] || [ ! -f "$prefix/installed" ]; then
  [ "$action" = describe ] || exit 79
  npm install --prefix "$prefix" --registry=https://registry.npmjs.org \
    --no-audit --no-fund --save-exact "@synara/cli@$version" >&2
  touch "$prefix/installed"
fi

export SYNARA_REMOTE_CONNECTIONS=1
export SYNARA_SSH_MANAGED_HOST=1
if [ "$action" = describe ] || [ "$action" = enroll ]; then
  node "$cli" --home-dir "$state" remote ssh-host --help >/dev/null 2>&1 || exit 81
  exec node "$cli" --home-dir "$state" remote ssh-host --action "$action"
fi

if [ ! -s "$root/local-auth" ]; then
  node -e 'require("node:fs").writeFileSync(process.argv[1], require("node:crypto").randomBytes(32).toString("base64url"), { mode: 0o600 })' "$root/local-auth"
fi
export SYNARA_AUTH_TOKEN="$(cat "$root/local-auth")"

ready() {
  node "$cli" --home-dir "$state" server status --json >/dev/null 2>&1
}
if ! ready; then
  cd "$HOME"
  nohup node "$cli" --home-dir "$state" --host 127.0.0.1 --no-browser \
    --no-auto-bootstrap-project-from-cwd --ssh-forward-port "$port" \
    </dev/null >>"$root/server.log" 2>&1 9>&- &
  pid=$!
  for attempt in $(seq 1 25); do
    ready && break
    kill -0 "$pid" 2>/dev/null || exit 80
    sleep 1
  done
  ready || exit 80
fi
forward_ready() {
  node -e 'fetch("http://127.0.0.1:" + process.argv[1] + "/health", { signal: AbortSignal.timeout(2000) }).then(response => { process.exitCode = response.ok ? 0 : 1 }, () => { process.exitCode = 1 })' "$port"
}
for attempt in $(seq 1 15); do
  forward_ready && break
  sleep 1
done
forward_ready || exit 80
if [ "$action" = invite ]; then
  exec node "$cli" --home-dir "$state" remote ssh-host --action invite
fi
printf 'SYNARA_SSH_V1 true\n'
`;

function runSshCommand(
  route: SshRoute,
  scopeKey: string,
  action: BootstrapAction,
  input: SshHostInput | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  const command = [
    "sh",
    "-lc",
    startHostScript,
    "synara-ssh",
    scopeKey,
    route.version,
    String(route.port),
    action,
  ]
    .map(quoteExternalMcpShellArgument)
    .join(" ");
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(action === "describe" ? 180_000 : 60_000),
  ]);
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
      if (deadline.aborted) {
        reject(error("SSH setup was cancelled or timed out."));
        return;
      }
      if (code !== 0) {
        const message =
          code === 78
            ? "The SSH host needs Linux, Node.js 24, npm and flock."
            : code === 255
              ? "Could not connect with OpenSSH. Check the alias, authentication and known host key in your terminal."
              : code === 80
                ? "The Synara runtime did not become ready on the SSH host."
                : code === 81
                  ? "This published Synara runtime does not support SSH setup yet."
                  : "Could not provision the Synara runtime. Check the SSH host’s Node and npm setup.";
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
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}

export async function provisionSshHost(options: {
  readonly route: SshRoute;
  readonly scopeKey: string;
  readonly input: SshHostInput;
  readonly signal: AbortSignal;
  readonly challenge: (
    environmentId: EnvironmentId,
  ) => Promise<NonNullable<SshHostInput["challenge"]>>;
}) {
  const { route, scopeKey, input, signal } = options;
  const describe = Schema.decodeUnknownSync(SshHostDescriptor);
  const initial = describe(await runSshCommand(route, scopeKey, "describe", input, signal));
  const enrolled = initial.hostId
    ? initial
    : describe(
        await runSshCommand(
          route,
          scopeKey,
          "enroll",
          {
            ...input,
            challenge: await options.challenge(initial.environmentId),
          },
          signal,
        ),
      );
  const invitation = Schema.decodeUnknownSync(RemotePairingBundle)(
    await runSshCommand(route, scopeKey, "invite", input, signal),
  );
  if (invitation.environmentId !== initial.environmentId || invitation.hostId !== enrolled.hostId)
    throw new WsRpcError({ message: "The SSH host identity changed during setup." });
  return invitation;
}

export async function ensureSshHost(route: SshRoute, scopeKey: string, signal: AbortSignal) {
  if ((await runSshCommand(route, scopeKey, "ensure", undefined, signal)) !== true)
    throw new Error("The runtime did not start on the SSH host.");
}
