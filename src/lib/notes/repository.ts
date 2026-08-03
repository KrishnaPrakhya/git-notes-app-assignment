import "server-only";

import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";

import { runGit } from "@/lib/git/command";
import { withRepositoryLock } from "@/lib/git/lock";
import {
  assertCleanRepository,
  commitPaths,
  getRepositoryHealth,
} from "@/lib/git/repository";

import { getNotesRepoRoot } from "./config";
import {
  assertRealNotePath,
  getNoteExtension,
  toAbsoluteNotePath,
  validateNotePath,
} from "./paths";
import { titleFromContent } from "./titles";
import type {
  IndexHealth,
  NoteDocument,
  NoteIndexEntry,
  NoteSummary,
  NotesCatalog,
  SaveNoteInput,
  SaveNoteResult,
} from "./types";

export class NoteConflictError extends Error {
  readonly latest: NoteDocument;

  constructor(latest: NoteDocument) {
    super("A newer version of this note has already been saved.");
    this.name = "NoteConflictError";
    this.latest = latest;
  }
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function walkNotes(
  absoluteDirectory: string,
  relativeDirectory: string,
): Promise<NoteSummary[]> {
  const entries = await readdir(absoluteDirectory, { withFileTypes: true });
  entries.sort((left, right) => comparePaths(left.name, right.name));

  const notes: NoteSummary[] = [];
  for (const entry of entries) {
    const absolutePath = path.join(absoluteDirectory, entry.name);
    const relativePath = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name;

    if (entry.isDirectory()) {
      notes.push(...(await walkNotes(absolutePath, relativePath)));
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const notePath = `notes/${relativePath}`;
    const extension = getNoteExtension(notePath);
    if (!extension) {
      continue;
    }

    const content = await readFile(absolutePath, "utf8");
    notes.push({
      path: notePath,
      title: titleFromContent(notePath, content),
      extension,
      directory: path.posix.dirname(notePath),
    });
  }

  return notes;
}

export async function discoverNotes(): Promise<NoteSummary[]> {
  const repoRoot = await getNotesRepoRoot();
  const notes = await walkNotes(path.join(repoRoot, "notes"), "");
  return notes.sort((left, right) => comparePaths(left.path, right.path));
}

export async function readStoredIndex(): Promise<NoteIndexEntry[]> {
  const repoRoot = await getNotesRepoRoot();
  const indexContent = await readFile(
    path.join(repoRoot, ".noteindex.json"),
    "utf8",
  );
  const parsed = JSON.parse(indexContent) as unknown;

  if (!Array.isArray(parsed)) {
    throw new Error(".noteindex.json must contain an array.");
  }

  return parsed.map((entry, index) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as NoteIndexEntry).path !== "string" ||
      typeof (entry as NoteIndexEntry).title !== "string"
    ) {
      throw new Error(`Invalid .noteindex.json entry at position ${index}.`);
    }

    return entry as NoteIndexEntry;
  });
}

export function serializeIndex(entries: NoteIndexEntry[]): string {
  const sortedEntries = [...entries].sort((left, right) =>
    comparePaths(left.path, right.path),
  );
  return `[\n${sortedEntries
    .map((entry) => `  ${JSON.stringify(entry)}`)
    .join(",\n")}\n]\n`;
}

export function compareIndex(
  discovered: NoteSummary[],
  indexed: NoteIndexEntry[],
): IndexHealth {
  const differences: string[] = [];
  const indexedByPath = new Map(indexed.map((entry) => [entry.path, entry.title]));
  const discoveredPaths = new Set(discovered.map((note) => note.path));

  for (const note of discovered) {
    const indexedTitle = indexedByPath.get(note.path);
    if (indexedTitle === undefined) {
      differences.push(`Missing from index: ${note.path}`);
    } else if (indexedTitle !== note.title) {
      differences.push(
        `Title mismatch for ${note.path}: expected “${note.title}”, found “${indexedTitle}”`,
      );
    }
  }

  for (const entry of indexed) {
    if (!discoveredPaths.has(entry.path)) {
      differences.push(`Indexed file does not exist: ${entry.path}`);
    }
  }

  return {
    consistent: differences.length === 0,
    discoveredCount: discovered.length,
    indexedCount: indexed.length,
    differences,
  };
}

export async function getNotesCatalog(): Promise<NotesCatalog> {
  const repoRoot = await getNotesRepoRoot();
  const [notes, indexed, repository] = await Promise.all([
    discoverNotes(),
    readStoredIndex(),
    getRepositoryHealth(repoRoot),
  ]);

  return {
    notes,
    index: compareIndex(notes, indexed),
    repository,
  };
}

export async function readNote(notePath: string): Promise<NoteDocument> {
  const repoRoot = await getNotesRepoRoot();
  const canonicalPath = validateNotePath(notePath);
  const absolutePath = toAbsoluteNotePath(repoRoot, canonicalPath);
  await assertRealNotePath(repoRoot, absolutePath);
  const content = await readFile(absolutePath, "utf8");
  const extension = getNoteExtension(canonicalPath);

  if (!extension) {
    throw new Error("Unsupported note type.");
  }

  return {
    path: canonicalPath,
    title: titleFromContent(canonicalPath, content),
    extension,
    directory: path.posix.dirname(canonicalPath),
    content,
    revision: createHash("sha256").update(content).digest("hex"),
  };
}

export async function saveNote(input: SaveNoteInput): Promise<SaveNoteResult> {
  const repoRoot = await getNotesRepoRoot();
  const canonicalPath = validateNotePath(input.path);

  return withRepositoryLock(repoRoot, `save:${canonicalPath}`, async () => {
    await assertCleanRepository(repoRoot);
    const current = await readNote(canonicalPath);

    if (current.revision !== input.expectedRevision) {
      throw new NoteConflictError(current);
    }

    if (current.content === input.content) {
      return { note: current, commit: null, unchanged: true };
    }

    const absoluteNotePath = toAbsoluteNotePath(repoRoot, canonicalPath);
    const indexPath = path.join(repoRoot, ".noteindex.json");
    const originalIndex = await readFile(indexPath, "utf8");

    try {
      await writeFile(absoluteNotePath, input.content, "utf8");
      const discovered = await discoverNotes();
      await writeFile(
        indexPath,
        serializeIndex(
          discovered.map(({ path: notePath, title }) => ({
            path: notePath,
            title,
          })),
        ),
        "utf8",
      );

      const updated = await readNote(canonicalPath);
      const summary = input.summary?.replace(/\s+/g, " ").trim().slice(0, 120);
      const body = [
        ...(summary ? [summary, ""] : []),
        "Notes-App-Operation: update",
        `Notes-App-Path: ${canonicalPath}`,
      ];
      const commit = await commitPaths(
        repoRoot,
        [canonicalPath, ".noteindex.json"],
        `Update note: ${updated.title}`,
        body,
      );

      return { note: updated, commit, unchanged: false };
    } catch (error) {
      await Promise.all([
        writeFile(absoluteNotePath, current.content, "utf8"),
        writeFile(indexPath, originalIndex, "utf8"),
      ]);
      await runGit(repoRoot, [
        "restore",
        "--staged",
        "--",
        canonicalPath,
        ".noteindex.json",
      ]).catch(() => undefined);
      throw error;
    }
  });
}
