# Code mode for agents

Only agents can run programs through the Synara agent gateway. Programs run in
[psychoscript](https://github.com/anomalyco/psychoscript), an interpreter that
exposes no host global: `process`, `fetch`, timers, `WebSocket`, `XMLHttpRequest`,
`navigator`, `document`, `window`, `module`, `exports`, `globalThis` and `eval`
are undefined, and every route to a compiled function (`new Function`, a host
function's constructor) is refused. `require` exists but resolves nothing —
neither a built-in nor a package — so no file system, network, process or timer
is reachable from a program. `Buffer` and `crypto.getRandomValues` are the
interpreter's own implementations, not Node's, and carry no file, process or
socket handle. `apps/server/src/agentGateway/codeModeConfinement.test.ts` holds
this list and is the authority for it.

The Synara gateway advertises one tool, `synara_run_code`. Pass JavaScript in `code`.
Use `await tools.find("task")` to search up to five authorized operations. An exact
name returns the schema or a field list for large schemas. To inspect one argument,
use `await tools.find("name", "field")`. Call an operation by its exact name.

```js
const result = await tools.call("synara_list_projects", {});
if (!result.ok) return result.error ?? result.value;
return result.value.projects.map(({ projectId, title }) => ({ projectId, title }));
```

Each operation uses the current turn's capabilities, availability checks, approvals
and audit path. Ending the turn or revoking its credential cancels the program.
Check what ran before retrying a failed program. Completed actions can persist.
Users can approve or decline individual requests and stop the turn from chat.

A program has 60 seconds of active time. When all pending calls await computer,
device or secret approval, the interpreter can pause until a decision or the
approval deadline. It resumes with the remaining time. A program permits 64
searches and calls combined, 16 KiB of source and 8 KiB of JSON output. Each call
can return up to 128 KiB of text for local filtering.
Console logs stay private to the program. Image bytes stay outside the interpreter.
Return `result.images` or the full call result to attach those images to the reply.
The program can collect up to 20 images totaling 10 MiB.

For example, one program can make 14 searches and 50 calls across different
tools. Check each result before starting a dependent action. For computer actions
that support it, set `include_screenshot: false` between checks. Refresh state
after a window or layout change and verify the final result.

A call that fails returns `{ok: false}` and the program keeps running, so read
`ok` before acting on its result — a failed lookup is not a reason to stop, and
not a result to build on. Two failures are stricter: once a computer, browser or
device input fails, or a user declines or denies an approval, later mutations are
refused with a message naming the earlier failure, while reads still work. Check
what already ran before retrying.
