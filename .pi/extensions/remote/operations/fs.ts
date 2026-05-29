/**
 * Filesystem tools (read/edit/write/ls/find) backed by the sandbox SDK.
 *
 * Paths arrive as absolute /workspace/... paths because the tool definitions
 * are created with cwd = WORKSPACE, so they map directly onto the SDK.
 */
import type {
  EditOperations,
  FindOperations,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { getSandbox } from "../session.ts";
import { log } from "../log.ts";

export const readOps: ReadOperations = {
  async readFile(path) {
    log("fs.read", path);
    return Buffer.from(await getSandbox().files.read(path), "utf8");
  },
  async access(path) {
    await getSandbox().files.stat(path); // throws if missing
  },
};

export const editOps: EditOperations = {
  async readFile(path) {
    return Buffer.from(await getSandbox().files.read(path), "utf8");
  },
  async writeFile(path, content) {
    log("fs.write", { path, bytes: content.length });
    await getSandbox().files.create(path, content);
  },
  async access(path) {
    await getSandbox().files.stat(path);
  },
};

export const writeOps: WriteOperations = {
  async writeFile(path, content) {
    log("fs.write", { path, bytes: content.length });
    await getSandbox().files.create(path, content);
  },
  async mkdir(dir) {
    await getSandbox().directories.create(dir);
  },
};

export const lsOps: LsOperations = {
  async exists(path) {
    const sb = getSandbox(); // throws clearly if no sandbox is running
    try {
      await sb.files.stat(path);
      return true;
    } catch {
      return false; // genuinely not found
    }
  },
  async stat(path) {
    const info = await getSandbox().files.stat(path);
    return { isDirectory: () => info.isDir };
  },
  async readdir(path) {
    log("fs.readdir", path);
    const entries = await getSandbox().directories.list(path);
    return entries.map((e) => e.name);
  },
};

export const findOps: FindOperations = {
  async exists(path) {
    const sb = getSandbox(); // throws clearly if no sandbox is running
    try {
      await sb.files.stat(path);
      return true;
    } catch {
      return false; // genuinely not found
    }
  },
  async glob(pattern, cwd, options) {
    const sb = getSandbox();
    const args = ["--glob", "--type", "f", "--hidden", "--color", "never"];
    for (const ignore of options.ignore) {
      args.push("--exclude", ignore);
    }
    args.push(pattern, cwd);
    log("fs.glob", { pattern, cwd });
    const result = await sb.execs.exec("fd", args);
    const paths = result.output
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return paths.slice(0, options.limit);
  },
};
