import "server-only";

import path from "node:path";
import { open, stat, unlink } from "node:fs/promises";

import { runGit } from "./command";

const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 60_000;

export class RepositoryBusyError extends Error {
  constructor() {
    super("Another note operation is still finishing. Please try again.");
    this.name = "RepositoryBusyError";
  }
}

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function getLockPath(repoRoot: string): Promise<string> {
  const result = await runGit(repoRoot, ["rev-parse", "--absolute-git-dir"]);
  return path.join(result.stdout.trim(), "notes-app.lock");
}

export async function withRepositoryLock<T>(
  repoRoot: string,
  operation: string,
  callback: () => Promise<T>,
): Promise<T> {
  const lockPath = await getLockPath(repoRoot);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let lockHandle;

  while (!lockHandle && Date.now() < deadline) {
    try {
      lockHandle = await open(lockPath, "wx");
      await lockHandle.writeFile(
        JSON.stringify({ operation, pid: process.pid, startedAt: Date.now() }),
        "utf8",
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw error;
      }

      const lockAge = Date.now() - (await stat(lockPath)).mtimeMs;
      if (lockAge > STALE_LOCK_MS) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }

      await wait(75);
    }
  }

  if (!lockHandle) {
    throw new RepositoryBusyError();
  }

  try {
    return await callback();
  } finally {
    await lockHandle.close();
    await unlink(lockPath).catch(() => undefined);
  }
}
