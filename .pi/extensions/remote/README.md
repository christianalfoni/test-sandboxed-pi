# pi-remote-sandbox

Run pi locally, but execute its file/shell tools inside a [Together
Sandbox](https://github.com/togethercomputer/together-sandbox) VM.

The LLM call stays on your machine. Only the agent's *side effects* — `read`,
`bash`, `edit`, `write`, `ls`, `find` — run in the sandbox, rooted at
`/workspace`. (`grep` is left to the model using `rg` via the remote `bash`.)

## How it works
pi's built-in tools accept a pluggable `operations` hook ("delegate to remote
systems"). This extension registers same-named tools whose operations are backed
by the Together Sandbox SDK, which *replaces* the built-ins. A module-level
singleton holds the active VM, so every tool targets whichever sandbox is running.

## Setup
```bash
export TOGETHER_API_KEY=...      # required for /remote
cd .pi/extensions/remote && npm install   # already done if node_modules exists
```

## Usage
- `/remote` — build a snapshot from the project (first run only; slow) and boot a
  VM. **Starts a fresh session** and tools now run inside the VM. State is cached
  in `.sandbox/env.json`.
- `/remote rebuild` — force a fresh snapshot (e.g. after big local changes).
- `/remote stop` or `/local` — shut the VM down. Tools then error until `/remote`.

While a VM is active, the agent's system prompt is augmented with sandbox-environment
instructions (you're in an ephemeral VM, cwd is `/workspace`, use `rg` not grep, etc.)
so it doesn't confuse the remote `/workspace` with your local machine. Resetting the
session on `/remote` clears any stale local-context conversation.

### Git
The snapshot bakes `.git`, so `/workspace` is a real repo. On `/remote` it runs
`git pull --ff-only` (non-fatal). Auth: a GitHub token is resolved locally from
`GITHUB_TOKEN`/`GH_TOKEN`, else `gh auth token`, then injected into every exec's env.
git's credential helper reads it (and `git@github.com:` remotes are rewritten to
HTTPS), so the agent can pull/push and use `gh` directly inside the VM.

While `/remote` works, an animated spinner widget above the editor shows live
progress (building snapshot → booting VM → syncing git). When ready, a summary
entry is posted into the transcript. The footer shows steady-state `🟢 remote` /
`⚪ remote`. (pi's native "Working…" indicator is streaming-only, so a widget is
used for command-time progress.)

Until a VM is running, tools return: *"No sandbox is running. Run /remote…"*.
The VM is only torn down on quit (not on `/reload` or session switches).

## Files
- `index.ts` — registers tools + `/remote` / `/local` commands
- `session.ts` — active-VM singleton + lifecycle
- `snapshot.ts` — resolve-or-build snapshot (+ generated Dockerfile)
- `state.ts` — `.sandbox/env.json` persistence
- `operations/bash.ts`, `operations/fs.ts` — SDK-backed tool operations

## Known limitations (POC)
- **Sandbox-only edits** — changes happen in the VM, not your local tree
  (that's the isolation point). A `/remote sync` to pull diffs back is a follow-up.
- **Snapshot staleness** — local edits need `/remote rebuild` to appear.
- **Text files only** — `files.read` returns strings, so binary/image reads
  aren't supported yet.
- **One VM per session**, torn down on `session_shutdown`.
