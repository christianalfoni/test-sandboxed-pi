/** Bash tool backed by the sandbox: streams output from a remote exec. */
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { getSandbox, getExecEnv } from "../session.ts";
import { log } from "../log.ts";

/** Safety net so a stuck stream can never hang the agent forever. */
const DEFAULT_TIMEOUT_MS = 120_000;

export const bashOps: BashOperations = {
  async exec(command, cwd, options) {
    const sb = getSandbox();
    const timeoutMs = options.timeout ?? DEFAULT_TIMEOUT_MS;
    log("bash.start", { command, cwd, timeoutMs });

    const env = getExecEnv();
    const ex = await sb.execs.create({
      command: "bash",
      args: ["-lc", command],
      cwd,
      ...(env ? { env } : {}),
      // autostart defaults to true — the exec is already running here.
    });
    log("bash.created", { id: ex.id, status: ex.status });

    let exitCode: number | null = null;
    let finished = false; // saw the exit event / stream ended naturally
    let timedOut = false;
    let aborted = false;

    // Replay from sequence 0 so we never miss the exit event of a command that
    // finished before we subscribed (the root cause of the earlier hangs).
    const stream = await sb.execs.streamOutput(ex.id, 0);
    const iterator = stream[Symbol.asyncIterator]();

    // One shared timeout + abort promise, raced against each iterator.next().
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<{ kind: "timeout" }>((resolve) => {
      timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
    });
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<{ kind: "abort" }>((resolve) => {
      if (options.signal?.aborted) resolve({ kind: "abort" });
      onAbort = () => resolve({ kind: "abort" });
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });

    try {
      while (true) {
        const next = await Promise.race([
          iterator.next().then((r) => ({ kind: "iter" as const, r })),
          timeoutPromise,
          abortPromise,
        ]);

        if (next.kind === "timeout") {
          timedOut = true;
          log("bash.timeout", { id: ex.id });
          break;
        }
        if (next.kind === "abort") {
          aborted = true;
          log("bash.abort", { id: ex.id });
          break;
        }
        if (next.r.done) {
          finished = true;
          log("bash.stream-end", { id: ex.id });
          break;
        }

        const evt = next.r.value;
        if (evt.output) options.onData(Buffer.from(evt.output, "utf8"));
        if (evt.exitCode !== undefined) {
          exitCode = evt.exitCode;
          finished = true;
          log("bash.exit", { id: ex.id, exitCode });
          break;
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) options.signal?.removeEventListener("abort", onAbort);
      // Close the SSE stream so the connection is released.
      iterator.return?.().catch(() => {});
      // If we bailed early (timeout/abort), kill the remote process.
      if (!finished) sb.execs.delete(ex.id).catch(() => {});
    }

    if (timedOut) {
      options.onData(
        Buffer.from(`\n[remote] command timed out after ${timeoutMs}ms\n`, "utf8"),
      );
    }

    log("bash.done", { id: ex.id, exitCode, finished, timedOut, aborted });
    return { exitCode: timedOut || aborted ? null : exitCode };
  },
};
