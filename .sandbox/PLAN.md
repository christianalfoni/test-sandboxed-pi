# `/remote` — Sandboxed pi extension (Approach C)

POC where **pi runs locally as normal**, but its file/shell **tools execute inside a
Together Sandbox VM**. The LLM call stays local; only the agent's *side effects*
(bash, read, write, edit, ls, find, grep) land in the sandbox. `/remote` swaps the
built-in tools for sandbox-backed ones; `/local` swaps back.

> Why C: pi's tools (`createReadTool`, `createBashTool`, …) each accept an
> `operations` hook explicitly designed to "delegate to remote systems (for example
> SSH)". We point those hooks at the sandbox SDK. No PTY, no TUI proxy, no RPC, no
> terminal takeover — it's just your local pi, with remote hands.

## What changed vs the earlier A/B plan
- ❌ No pi installed in the sandbox. ❌ No PTY/streamOutput terminal bridge.
- ❌ No `~/.pi/auth.json` copy — **the model API key stays local** (pi runs locally).
- ✅ Snapshot only needs the project files + search binaries (`ripgrep`, `fd`).
- ✅ The "proxy" is just 6–7 `operations` objects backed by the sandbox SDK.

---

## How tool override works (the one thing to de-risk first)
pi's `ExtensionAPI` gives us:
- `pi.registerTool(def)` — register a tool definition (we use `createReadToolDefinition(cwd, {operations})` etc., which produce defs with the **standard names** `read`/`bash`/`edit`/`write`/`ls`/`find`/`grep` and standard rendering/diffs).
- `pi.getAllTools()` / `pi.getActiveTools()` / `pi.setActiveTools(names)` — runtime introspection + enable/disable by name.

**Open question (Milestone 0):** does registering a tool named `read` shadow the
built-in `read`? Verify via `getAllTools()`/`getActiveTools()` in a throwaway
extension. Expected: extension tool wins, or both exist and `setActiveTools`
selects. If neither, fallback = register under the same names and confirm the
agent calls ours. This gates the whole approach, so prove it before building.

## Sandbox path model
Built-in tools resolve paths against a `cwd`. We construct the sandbox tool defs
with **`cwd = "/workspace"`** (the project root inside the VM). So:
- The model sees and uses `/workspace/...` paths (correct — it *is* in the box).
- `operations` receive absolute `/workspace/...` paths usable directly by the SDK.
- No local↔remote path translation needed.

---

## File layout
```
.pi/extensions/remote/
  index.ts          # factory: registerCommand remote/local, registerTool x N
  session.ts        # module-level sandbox handle + lifecycle (boot/teardown)
  snapshot.ts       # resolve-or-create snapshot + Dockerfile generation
  state.ts          # read/write .sandbox/env.json
  operations/
    bash.ts         # BashOperations  -> execs
    fs.ts           # Read/Edit/Write/Ls/Find/Grep operations -> files/dirs/execs
  package.json      # dep: together-sandbox
.sandbox/
  env.json          # { snapshotAlias, snapshotId, createdAt }   (gitignored)
  Dockerfile        # generated
  .dockerignore     # node_modules, .git, .sandbox/env.json
  PLAN.md
```
Directory extension (multi-file + npm dep) ⇒ needs `package.json` + local `npm install`.

---

## Step 1 — State (`state.ts`)
`readEnv(cwd)` / `writeEnv(cwd, env)` over `.sandbox/env.json`.
`EnvFile = { snapshotAlias, snapshotId, createdAt }`.

## Step 2 — Snapshot (`snapshot.ts`)
`resolveSnapshot(sdk, cwd, ui): Promise<alias>`
1. `env = readEnv(cwd)`; if set → `sdk.snapshots.getByAlias(env.snapshotAlias)`; return on success, fall through on 404.
2. Generate `.sandbox/Dockerfile`:
   ```dockerfile
   FROM debian:bookworm-slim
   RUN apt-get update && apt-get install -y ripgrep fd-find git ca-certificates \
       && rm -rf /var/lib/apt/lists/* && ln -s "$(which fdfind)" /usr/local/bin/fd
   WORKDIR /workspace
   COPY . /workspace
   ```
   (No node/pi — pi runs locally. `rg`/`fd` power grep/find.)
3. `alias = "sandboxed-pi-" + basename(cwd) + "@latest"`.
4. `sdk.snapshots.create({ context: cwd, dockerfile: ".sandbox/Dockerfile", alias, onProgress: e => ui.setStatus("snap", e.output) })`.
5. `writeEnv(...)`; clear status; return alias.

## Step 3 — Session lifecycle (`session.ts`)
Module-level singleton so the operations closures and commands share one VM.
- `let active: { sdk, sandbox, sandboxId } | null`.
- `getSandbox()` — accessor used by all operations; throws "run /remote first" if null.
- `boot(sdk, alias)` — `create({snapshotAlias})` → `start(id)` → set `active`.
- `teardown()` — `sandbox.shutdown()`; clear `active`.

## Step 4 — Operations (the "proxy")
All map directly onto the SDK. `sb = getSandbox()`.

**Bash** (`BashOperations`):
```
exec(command, cwd, {onData, signal, timeout, env}):
  ex = await sb.execs.create({ command:"bash", args:["-lc", command], cwd, env })
  await sb.execs.start(ex.id)
  stream = await sb.execs.streamOutput(ex.id)
  for await (ev of stream) { onData(Buffer.from(ev.output));
                             if (ev.exitCode !== undefined) exit = ev.exitCode }
  signal?.onabort -> sb.execs.delete(ex.id); timeout -> race + delete
  return { exitCode: exit }
```
**Read** (`ReadOperations`): `readFile`→`Buffer.from(await sb.files.read(p))`;
`access`→`await sb.files.stat(p)` (throws if missing); `detectImageMimeType`→infer by ext (optional).
**Edit** (`EditOperations`): `readFile`/`access` as above; `writeFile`→`sb.files.create(p, content)`.
**Write** (`WriteOperations`): `writeFile`→`sb.files.create`; `mkdir`→`sb.directories.create`.
**Ls** (`LsOperations`): `exists`→stat→bool; `stat`→`{isDirectory:()=>info.type==="dir"}`; `readdir`→`sb.directories.list(p)` names.
**Find** (`FindOperations`): `exists`→stat; `glob(pattern,cwd,{ignore,limit})`→run `fd`/`find` via a bash exec, return paths (clean shell-out).
**Grep** (`GrepOperations`): `isDirectory`→stat; `readFile`→`sb.files.read`.
  ⚠️ built-in grep's file *enumeration* under custom operations is unclear (no
  `readdir` in the interface). **Milestone gates this**: if grep can't walk
  remotely, fall back to letting the model run `rg` through the remote **bash**
  tool, and leave grep local-disabled. Decide after the spike.

## Step 5 — Commands & wiring (`index.ts`)
At **factory load** (sandbox may not exist yet — operations close over `getSandbox()`):
```ts
export default function (pi: ExtensionAPI) {
  const cwd = "/workspace";
  pi.registerTool(createReadToolDefinition(cwd,  { operations: readOps  }));
  pi.registerTool(createBashToolDefinition(cwd,  { operations: bashOps  }));
  pi.registerTool(createEditToolDefinition(cwd,  { operations: editOps  }));
  pi.registerTool(createWriteToolDefinition(cwd, { operations: writeOps }));
  pi.registerTool(createLsToolDefinition(cwd,    { operations: lsOps    }));
  pi.registerTool(createFindToolDefinition(cwd,  { operations: findOps  }));
  // grep: per spike outcome

  pi.registerCommand("remote", { description:"Run tools inside a Together sandbox",
    handler: async (_a, ctx) => {
      const apiKey = process.env.TOGETHER_API_KEY;
      if (!apiKey) return ctx.ui.notify("Set TOGETHER_API_KEY","error");
      const sdk = new TogetherSandbox({ apiKey });
      ctx.ui.setStatus("remote","booting sandbox…");
      const alias = await resolveSnapshot(sdk, ctx.cwd, ctx.ui);
      await boot(sdk, alias);
      pi.setActiveTools([...sandboxToolNames]);   // swap local -> remote
      ctx.ui.setStatus("remote","🟢 remote");
      ctx.ui.notify("Tools now run in the sandbox","info");
    }});

  pi.registerCommand("local", { description:"Run tools locally again",
    handler: async (_a, ctx) => {
      await teardown();
      pi.setActiveTools([...localBuiltinNames]);  // restore built-ins
      ctx.ui.setStatus("remote", undefined);
      ctx.ui.notify("Tools now run locally","info");
    }});

  pi.on("session_shutdown", async () => { await teardown(); });
}
```
- `setActiveTools` swaps the active set. Exact restore list comes from
  `getActiveTools()` captured before swapping (Milestone 0 confirms names).
- Footer status (`setStatus`) shows 🟢 remote so the sandbox state is always visible.

---

## Milestones
0. ✅ **Spike (gating):** confirmed `registerTool({name:"read"})` *replaces* the
   built-in (readCount=1, source=extension); other built-ins untouched;
   `setActiveTools` works; default active set is read/bash/edit/write.
1. ✅ Scaffold dir package + `npm i together-sandbox@^1.12.0`; extension loads.
2. ✅ `state.ts` + `snapshot.ts` written (Dockerfile bakes project + rg/fd).
   ⏳ live snapshot build needs TOGETHER_API_KEY.
3. ✅ `session.ts` + bash op + all wiring; verified via print-mode that the agent's
   `bash` call routes to our sandbox op and returns the guard error when no VM.
   ⏳ live `/remote` boot + round-trip needs TOGETHER_API_KEY.
4. ✅ fs ops written (read/write/edit/ls/find). ⏳ live verification pending key.
5. ✅ grep left to bash `rg`; `/local` + `/remote stop`; `session_shutdown` teardown;
   footer status via `setStatus`.

## Status: code complete; needs TOGETHER_API_KEY for live verification
Set the key and run `pi`, then `/remote` (first run builds the snapshot — slow),
then ask the agent to e.g. "run `uname -a` and list /workspace".

## Risks / caveats (POC-acceptable)
- **Tool-override semantics** — unproven until Milestone 0; everything hinges on it.
- **Grep enumeration** — may need the bash-`rg` fallback.
- **Edits are sandbox-only** — local files don't change (that's the isolation point).
  Follow-up: `/remote sync` to pull diffs back (files API or `git diff` over bash).
- **Snapshot staleness** — local edits need a re-snapshot; add `/remote rebuild` later.
- **bash exec semantics** — confirm `streamOutput` carries a final `exitCode`, and
  that abort/timeout map cleanly to `execs.delete`.
- **One VM per session** — module singleton; ensure teardown on crash/shutdown so
  VMs don't leak (add `/remote stop` + a stale-VM cleanup later).

## Follow-ups (post-POC)
`/remote rebuild`, `/remote sync` (pull changes back), `/remote stop`, live file
push instead of re-snapshot, multiple concurrent sandboxes.
