import path from "node:path";
import { realpath } from "node:fs/promises";

import { NOTE_EXTENSIONS, type NoteExtension } from "./types";

const ALLOWED_EXTENSIONS = new Set<string>(NOTE_EXTENSIONS);

export class InvalidNotePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidNotePathError";
  }
}

export function getNoteExtension(notePath: string): NoteExtension | undefined {
  const extension = path.posix.extname(notePath).toLowerCase();
  return ALLOWED_EXTENSIONS.has(extension)
    ? (extension as NoteExtension)
    : undefined;
}

export function validateNotePath(candidate: string): string {
  if (!candidate || candidate.includes("\0")) {
    throw new InvalidNotePathError("A note path is required.");
  }

  if (candidate.includes("\\") || /^[a-zA-Z]:/.test(candidate)) {
    throw new InvalidNotePathError("Note paths must use forward slashes.");
  }

  const normalized = candidate.normalize("NFC");
  if (normalized !== candidate || path.posix.normalize(candidate) !== candidate) {
    throw new InvalidNotePathError("The note path is not canonical.");
  }

  if (
    path.posix.isAbsolute(candidate) ||
    !candidate.startsWith("notes/") ||
    candidate === "notes/"
  ) {
    throw new InvalidNotePathError("Notes must be files inside notes/.");
  }

  if (!getNoteExtension(candidate)) {
    throw new InvalidNotePathError(
      `Unsupported note type. Allowed extensions: ${NOTE_EXTENSIONS.join(", ")}.`,
    );
  }

  return candidate;
}

export function toAbsoluteNotePath(repoRoot: string, notePath: string): string {
  const canonicalPath = validateNotePath(notePath);
  const notesRoot = path.resolve(repoRoot, "notes");
  const absolutePath = path.resolve(repoRoot, ...canonicalPath.split("/"));
  const relativePath = path.relative(notesRoot, absolutePath);

  if (
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath === ".." ||
    path.isAbsolute(relativePath)
  ) {
    throw new InvalidNotePathError("The note path escapes notes/.");
  }

  return absolutePath;
}

export async function assertRealNotePath(
  repoRoot: string,
  absolutePath: string,
): Promise<void> {
  const [realNotesRoot, realNotePath] = await Promise.all([
    realpath(path.join(repoRoot, "notes")),
    realpath(absolutePath),
  ]);
  const relativePath = path.relative(realNotesRoot, realNotePath);

  if (
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath === ".." ||
    path.isAbsolute(relativePath)
  ) {
    throw new InvalidNotePathError("The note resolves outside notes/.");
  }
}
