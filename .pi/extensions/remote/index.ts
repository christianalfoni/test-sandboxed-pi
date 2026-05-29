/**
 * pi-remote-sandbox — run pi locally, but execute its file/shell tools inside
 * a Together Sandbox VM.
 *
 * The extension overrides the built-in read/bash/edit/write/ls/find tools with
 * sandbox-backed versions rooted at /workspace. `/remote` boots a VM (building a
 * snapshot from the project on first run); `/local` (or `/remote stop`) tears it
 * down. Until a VM is running, the tools return a clear "run /remote" error.
 */
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { TogetherSandbox } from "together-sandbox";
import { bashOps } from "./operations/bash.ts";
import { editOps, findOps, lsOps, readOps, writeOps } from "./operations/fs.ts";
import { resolveSnapshot } from "./snapshot.ts";
import { getSandbox, isActive, setActive, teardown, WORKSPACE } from "./session.ts";
import { resolveLocalGitHubToken, setupGitAndPull } from "./git.ts";
import { startProgress } from "./progress.ts";
import { log } from "./log.ts";

/** Tools we override and keep active (grep is intentionally left to bash `rg`). */
const REMOTE_TOOLS = ["read", "bash", "edit", "write", "ls", "find"];

/** Appended to the system prompt while a sandbox is active. */
const REMOTE_ENV_PROMPT = `# Remote sandbox environment

You are running inside an ephemeral Together Sandbox VM — NOT the user's local machine.

- Your working directory is \`/workspace\`; the project lives there. Use \`/workspace/...\` paths.
- Every tool (bash, read, edit, write, ls, find) executes inside this VM. The local
  filesystem and any paths outside \`/workspace\` are not available.
- File changes live only inside this VM and do not affect the user's local files.
- It is a Debian environment with bash, git, GitHub CLI (\`gh\`), ripgrep (\`rg\`) and \`fd\`.
  There is no \`grep\` tool — search with \`rg\` via bash. You may install packages as needed.
- \`/workspace\` is a git checkout, pulled to latest on startup. git and \`gh\` are
  authenticated via a GitHub token (when available), so you can pull/push/PR directly.
- Ignore any earlier reference to a local working directory; the sandbox is authoritative.`;

function statusText(): string {
  return isActive() ? "🟢 remote" : "⚪ remote: /remote to start";
}

export default function (pi: ExtensionAPI) {
  // Override built-ins with sandbox-backed tools (cwd = /workspace).
  pi.registerTool(createReadToolDefinition(WORKSPACE, { operations: readOps }));
  pi.registerTool(createBashToolDefinition(WORKSPACE, { operations: bashOps }));
  pi.registerTool(createEditToolDefinition(WORKSPACE, { operations: editOps }));
  pi.registerTool(createWriteToolDefinition(WORKSPACE, { operations: writeOps }));
  pi.registerTool(createLsToolDefinition(WORKSPACE, { operations: lsOps }));
  pi.registerTool(createFindToolDefinition(WORKSPACE, { operations: findOps }));

  pi.on("session_start", async (_event, ctx) => {
    // ls/find aren't active by default — enable the full remote set.
    pi.setActiveTools(REMOTE_TOOLS);
    ctx.ui.setStatus("remote", statusText());
  });

  // Inject sandbox-environment instructions into the system prompt while active.
  pi.on("before_agent_start", async (event) => {
    if (!isActive()) return;
    return { systemPrompt: `${event.systemPrompt}\n\n${REMOTE_ENV_PROMPT}` };
  });

  // Only tear down the VM on a real quit — NOT on session replacement
  // (new/fork/resume/reload all emit session_shutdown too).
  pi.on("session_shutdown", async (event) => {
    if (event.reason === "quit") await teardown();
  });

  pi.registerCommand("remote", {
    description: "Boot a Together sandbox; pi's tools run inside it (args: stop|rebuild)",
    handler: async (args, ctx) => {
      const sub = args.trim();

      if (sub === "stop") {
        await teardown();
        ctx.ui.setStatus("remote", statusText());
        ctx.ui.notify("Sandbox stopped — tools need /remote again", "info");
        return;
      }

      const apiKey = process.env.TOGETHER_API_KEY;
      if (!apiKey) {
        ctx.ui.notify("Set TOGETHER_API_KEY to use /remote", "error");
        return;
      }
      if (isActive() && sub !== "rebuild") {
        ctx.ui.notify("Sandbox already running", "info");
        return;
      }
      if (isActive()) await teardown();

      const sdk = new TogetherSandbox({ apiKey });
      const progress = startProgress(ctx.ui, "starting remote sandbox…");
      try {
        log("remote.activate", { rebuild: sub === "rebuild" });
        progress.set("resolving snapshot…");
        const snapshotId = await resolveSnapshot(
          sdk,
          ctx.cwd,
          (s) => progress.set(s),
          sub === "rebuild",
        );
        log("remote.snapshot", { snapshotId });

        const githubToken = resolveLocalGitHubToken();
        progress.set("booting VM…");
        const info = await sdk.sandboxes.create({ snapshotId });
        const sandbox = await sdk.sandboxes.start(info.id);
        setActive({ sdk, sandbox, sandboxId: info.id, githubToken });
        log("remote.ready", { sandboxId: info.id, hasToken: !!githubToken });

        progress.set("syncing git…");
        const git = await setupGitAndPull(getSandbox(), githubToken);
        progress.stop();

        // Reset to a clean session so stale local context doesn't confuse the
        // agent. The new session's first turn picks up REMOTE_ENV_PROMPT via
        // before_agent_start (VM survives because reason !== "quit").
        //
        // NOTE: the captured `ctx`/`pi` are stale after newSession() — all
        // post-replacement work must use the ctx passed to withSession.
        await ctx.newSession({
          withSession: async (newCtx) => {
            newCtx.ui.setStatus("remote", statusText());
            await newCtx.sendMessage({
              customType: "remote",
              content:
                `🟢 **Remote sandbox ready** — \`${info.id}\`\n` +
                `- ${git.message}\n` +
                "- tools now run in `/workspace`",
            });
          },
        });
      } catch (e) {
        log("remote.error", { message: (e as Error).message, stack: (e as Error).stack });
        await teardown();
        // ctx may be stale if the failure came from newSession(); guard UI calls.
        try {
          progress.stop();
          ctx.ui.setStatus("remote", statusText());
          ctx.ui.notify(`Sandbox failed: ${(e as Error).message}`, "error");
        } catch {
          /* stale ctx after session replacement — already logged above */
        }
      }
    },
  });

  pi.registerCommand("local", {
    description: "Stop the sandbox; tools require /remote again",
    handler: async (_args, ctx) => {
      await teardown();
      ctx.ui.setStatus("remote", statusText());
      ctx.ui.notify("Sandbox stopped", "info");
    },
  });
}
