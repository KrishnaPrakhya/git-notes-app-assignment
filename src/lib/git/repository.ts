import "server-only";

import type { RepositoryHealth } from "@/lib/notes/types";

import { runGit } from "./command";

export async function getRepositoryHealth(
  repoRoot: string,
): Promise<RepositoryHealth> {
  const [branchResult, headResult, statusResult] = await Promise.all([
    runGit(repoRoot, ["branch", "--show-current"]),
    runGit(repoRoot, ["rev-parse", "HEAD"]),
    runGit(repoRoot, ["status", "--porcelain=v1", "--untracked-files=all"]),
  ]);
  const changes = statusResult.stdout
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);

  return {
    branch: branchResult.stdout.trim() || "detached HEAD",
    head: headResult.stdout.trim(),
    clean: changes.length === 0,
    changes,
  };
}

export async function assertCleanRepository(repoRoot: string): Promise<void> {
  const health = await getRepositoryHealth(repoRoot);
  if (!health.clean) {
    throw new Error(
      "The notes repository has changes outside this operation. Commit or discard them before saving from the app.",
    );
  }
}

export async function commitPaths(
  repoRoot: string,
  paths: string[],
  subject: string,
  bodyLines: string[] = [],
): Promise<string> {
  const uniquePaths = [...new Set(paths)];
  await runGit(repoRoot, ["add", "--", ...uniquePaths]);

  const staged = await runGit(repoRoot, ["diff", "--cached", "--name-only"]);
  if (!staged.stdout.trim()) {
    throw new Error("There are no note changes to commit.");
  }

  const commitArgs = ["commit", "-m", subject];
  if (bodyLines.length > 0) {
    commitArgs.push("-m", bodyLines.join("\n"));
  }
  await runGit(repoRoot, commitArgs);

  const head = await runGit(repoRoot, ["rev-parse", "HEAD"]);
  return head.stdout.trim();
}

/** Stages additions, edits, and deletions beneath the explicitly supplied paths. */
export async function commitChangedPaths(
  repoRoot: string,
  paths: string[],
  subject: string,
  bodyLines: string[] = [],
): Promise<string> {
  const uniquePaths = [...new Set(paths)];
  await runGit(repoRoot, ["add", "-A", "--", ...uniquePaths]);

  const staged = await runGit(repoRoot, ["diff", "--cached", "--name-only"]);
  if (!staged.stdout.trim()) {
    throw new Error("There are no staged note changes to commit.");
  }

  const commitArgs = ["commit", "-m", subject];
  if (bodyLines.length > 0) commitArgs.push("-m", bodyLines.join("\n"));
  await runGit(repoRoot, commitArgs);
  const head = await runGit(repoRoot, ["rev-parse", "HEAD"]);
  return head.stdout.trim();
}
