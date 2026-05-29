/**
 * Git integration for the sandbox:
 *  - resolve a GitHub token locally (env or `gh auth token`)
 *  - configure git auth inside the VM and pull latest on boot
 */
import { execFileSync } from "node:child_process";
import type { Sandbox } from "together-sandbox";
import { WORKSPACE } from "./session.ts";
import { log } from "./log.ts";

/** Best-effort: GITHUB_TOKEN/GH_TOKEN env, else the local `gh` CLI. */
export function resolveLocalGitHubToken(): string | undefined {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    const token = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return token || undefined;
  } catch {
    return undefined;
  }
}

export interface GitSetupResult {
  /** Whether /workspace is a git work tree. */
  repo: boolean;
  /** Whether `git pull` succeeded. */
  pulled: boolean;
  /** Short human-readable status for the UI. */
  message: string;
}

async function run(
  sb: Sandbox,
  args: string[],
  env?: Record<string, string>,
): Promise<{ exitCode: number; output: string }> {
  return sb.execs.exec(args[0], args.slice(1), env ? { env } : undefined);
}

/**
 * Configure git auth (if we have a token) and pull the latest changes.
 * Never throws — failures are logged and surfaced via the returned message.
 */
export async function setupGitAndPull(
  sb: Sandbox,
  token: string | undefined,
): Promise<GitSetupResult> {
  try {
    // Baked .git is owned by root; avoid "dubious ownership" complaints.
    await run(sb, ["git", "config", "--global", "--add", "safe.directory", WORKSPACE]);

    const check = await run(sb, ["git", "-C", WORKSPACE, "rev-parse", "--is-inside-work-tree"]);
    if (check.exitCode !== 0 || check.output.trim() !== "true") {
      log("git.norepo", { output: check.output.trim() });
      return { repo: false, pulled: false, message: "no git repo" };
    }

    if (token) {
      // Credential helper reads $GITHUB_TOKEN from the exec env at pull time.
      await run(sb, [
        "git", "config", "--global", "credential.helper",
        '!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f',
      ]);
      // Let token-based HTTPS satisfy SSH-style remotes too.
      await run(sb, [
        "git", "config", "--global", "url.https://github.com/.insteadOf", "git@github.com:",
      ]);
      // A default identity so any merge commit doesn't fail.
      await run(sb, ["git", "config", "--global", "user.name", "pi-remote"]);
      await run(sb, ["git", "config", "--global", "user.email", "pi-remote@local"]);
    }

    const env = token ? { GITHUB_TOKEN: token, GH_TOKEN: token } : undefined;
    const pull = await run(sb, ["git", "-C", WORKSPACE, "pull", "--ff-only"], env);
    const out = pull.output.trim();
    log("git.pull", { exitCode: pull.exitCode, hasToken: !!token, output: out.slice(0, 800) });

    if (pull.exitCode === 0) {
      const upToDate = /Already up to date/i.test(out);
      return { repo: true, pulled: true, message: upToDate ? "git up to date" : "git pulled" };
    }
    return {
      repo: true,
      pulled: false,
      message: token ? "git pull failed (see log)" : "git pull failed (no token)",
    };
  } catch (e) {
    log("git.error", { message: (e as Error).message });
    return { repo: false, pulled: false, message: "git setup error (see log)" };
  }
}
