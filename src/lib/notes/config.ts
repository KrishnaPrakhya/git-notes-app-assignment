import "server-only";

import path from "node:path";
import { access, constants } from "node:fs/promises";

let validatedRoot: string | undefined;

export async function getNotesRepoRoot(): Promise<string> {
  const configuredPath = process.env.NOTES_REPO_PATH?.trim();
  const root = path.resolve(
    /* turbopackIgnore: true */ process.cwd(),
    configuredPath || "../notes-interview",
  );

  if (validatedRoot === root) {
    return root;
  }

  await Promise.all([
    access(path.join(root, ".git"), constants.R_OK),
    access(path.join(root, "notes"), constants.R_OK),
    access(path.join(root, ".noteindex.json"), constants.R_OK),
  ]);

  validatedRoot = root;
  return root;
}
