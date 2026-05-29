/** Tiny append-only logger to .sandbox/remote.log for debugging the proxy. */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const LOG_DIR = join(process.cwd(), ".sandbox");
const LOG_PATH = join(LOG_DIR, "remote.log");

function fmt(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function log(event: string, data?: unknown): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    const line = `[${new Date().toISOString()}] ${event}${
      data === undefined ? "" : ` ${fmt(data)}`
    }\n`;
    appendFileSync(LOG_PATH, line);
  } catch {
    // never let logging break a tool
  }
}
