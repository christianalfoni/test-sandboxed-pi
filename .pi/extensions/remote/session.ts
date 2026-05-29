/**
 * Holds the active sandbox VM.
 *
 * IMPORTANT: pi loads extensions with jiti `moduleCache: false`, so every
 * session replacement (newSession/fork/switch/reload) re-imports this file into
 * a *fresh* module graph. A plain module-level variable would therefore reset to
 * null after `/remote` does a session reset. We stash the handle on `globalThis`
 * under a registered Symbol so it is shared across all module graphs in the
 * process.
 */
import type { Sandbox, TogetherSandbox } from "together-sandbox";

/** Project root inside the VM (where the snapshot COPYs the project). */
export const WORKSPACE = "/workspace";

interface ActiveSession {
  sdk: TogetherSandbox;
  sandbox: Sandbox;
  sandboxId: string;
  /** GitHub token to inject into exec env (for git/gh), if resolved. */
  githubToken?: string;
}

interface Store {
  active: ActiveSession | null;
}

const STORE_KEY = Symbol.for("pi-remote-sandbox/store");

function store(): Store {
  const g = globalThis as Record<symbol, unknown>;
  if (!g[STORE_KEY]) g[STORE_KEY] = { active: null } satisfies Store;
  return g[STORE_KEY] as Store;
}

export function isActive(): boolean {
  return store().active !== null;
}

export function currentSandboxId(): string | undefined {
  return store().active?.sandboxId;
}

/** Accessor used by every tool operation. Throws until `/remote` runs. */
export function getSandbox(): Sandbox {
  const { active } = store();
  if (!active) {
    throw new Error(
      "No sandbox is running. Run /remote to boot one before using tools.",
    );
  }
  return active.sandbox;
}

export function setActive(session: ActiveSession): void {
  store().active = session;
}

/** Env to inject into every remote exec (currently just GitHub auth). */
export function getExecEnv(): Record<string, string> | undefined {
  const token = store().active?.githubToken;
  if (!token) return undefined;
  return { GITHUB_TOKEN: token, GH_TOKEN: token };
}

/** Shut down the VM (best-effort) and clear the handle. */
export async function teardown(): Promise<void> {
  const s = store();
  const current = s.active;
  s.active = null;
  if (!current) return;
  try {
    await current.sandbox.shutdown();
  } catch {
    // best-effort: VM may already be gone
  }
}
