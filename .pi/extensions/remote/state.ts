/** Persisted sandbox metadata, stored at `.sandbox/env.json`. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface EnvFile {
  /** Snapshot id we boot from (the source of truth). */
  snapshotId: string;
  /** Human-readable alias, best-effort (for the Together dashboard). */
  alias?: string;
  /** ISO timestamp of the last snapshot build. */
  createdAt: string;
}

function sandboxDir(cwd: string): string {
  return join(cwd, ".sandbox");
}

function envPath(cwd: string): string {
  return join(sandboxDir(cwd), "env.json");
}

export function readEnv(cwd: string): EnvFile | null {
  try {
    return JSON.parse(readFileSync(envPath(cwd), "utf8")) as EnvFile;
  } catch {
    return null;
  }
}

export function writeEnv(cwd: string, env: EnvFile): void {
  mkdirSync(sandboxDir(cwd), { recursive: true });
  writeFileSync(envPath(cwd), `${JSON.stringify(env, null, 2)}\n`);
}
