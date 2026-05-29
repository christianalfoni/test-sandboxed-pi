/**
 * Resolve an existing snapshot or build a fresh one from the project.
 *
 * The snapshot bakes the project into /workspace and installs the search
 * binaries (ripgrep, fd) the find/bash tools rely on. pi itself is NOT
 * installed in the VM — it runs locally; only the tools execute remotely.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { TogetherSandbox } from "together-sandbox";
import { readEnv, writeEnv } from "./state.ts";
import { log } from "./log.ts";

const DOCKERFILE = `FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \\
      ripgrep fd-find git ca-certificates curl gnupg \\
  && ln -sf "$(command -v fdfind)" /usr/local/bin/fd \\
  && ( mkdir -p -m 755 /etc/apt/keyrings \\
       && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \\
       && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \\
       && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \\
       && apt-get update && apt-get install -y --no-install-recommends gh ) \\
     || echo "gh install skipped" \\
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY . /workspace
`;

// NOTE: .git is intentionally NOT ignored — /workspace must be a real repo.
const DOCKERIGNORE = `**/node_modules
.sandbox/env.json
.sandbox/remote.log
`;

/** Returns the snapshot id to boot from (building one if needed). */
export async function resolveSnapshot(
  sdk: TogetherSandbox,
  cwd: string,
  onStep: (text: string) => void,
  forceRebuild = false,
): Promise<string> {
  const existing = readEnv(cwd);
  if (existing?.snapshotId && !forceRebuild) {
    try {
      await sdk.snapshots.getById(existing.snapshotId);
      return existing.snapshotId;
    } catch {
      // snapshot no longer exists remotely — fall through and rebuild
    }
  }

  const dir = join(cwd, ".sandbox");
  mkdirSync(dir, { recursive: true });
  const dockerfilePath = join(dir, "Dockerfile");
  writeFileSync(dockerfilePath, DOCKERFILE);
  // .dockerignore must live at the build context root.
  writeFileSync(join(cwd, ".dockerignore"), DOCKERIGNORE);

  // Build WITHOUT an alias: a backend alias step can 500 (e.g. re-pointing an
  // existing alias) and would fail the whole create even after a good build.
  onStep("building snapshot…");
  const result = await sdk.snapshots.create({
    context: cwd,
    dockerfile: dockerfilePath,
    onProgress: (e) => onStep(`snapshot: ${e.step}`),
  });

  // Aliasing is a best-effort nicety for the dashboard — never fatal.
  const alias = `sandboxed-pi-${basename(cwd)}@latest`;
  let aliased: string | undefined;
  try {
    await sdk.snapshots.alias(result.snapshotId, alias);
    aliased = alias;
  } catch (e) {
    log("snapshot.alias-skip", { alias, message: (e as Error).message });
  }

  writeEnv(cwd, {
    snapshotId: result.snapshotId,
    alias: aliased,
    createdAt: new Date().toISOString(),
  });
  return result.snapshotId;
}
