import "server-only";

import { execFile } from "node:child_process";

export type GitResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export class GitCommandError extends Error {
  readonly result: GitResult;

  constructor(args: string[], result: GitResult) {
    super(result.stderr.trim() || `git ${args[0] ?? ""} failed.`);
    this.name = "GitCommandError";
    this.result = result;
  }
}

export async function runGit(
  repoRoot: string,
  args: string[],
  options: { allowedExitCodes?: number[] } = {},
): Promise<GitResult> {
  const safeRoot = repoRoot.replaceAll("\\", "/");
  const commandArgs = [
    "-c",
    `safe.directory=${safeRoot}`,
    "-C",
    repoRoot,
    ...args,
  ];

  const result = await new Promise<GitResult>((resolve) => {
    execFile(
      "git",
      commandArgs,
      { encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const exitCode =
          typeof error?.code === "number" ? error.code : error ? 1 : 0;
        resolve({ stdout, stderr, exitCode });
      },
    );
  });

  const allowedExitCodes = new Set([0, ...(options.allowedExitCodes ?? [])]);
  if (!allowedExitCodes.has(result.exitCode)) {
    throw new GitCommandError(args, result);
  }

  return result;
}
