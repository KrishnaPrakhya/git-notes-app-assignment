import "server-only";

import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

import { getRepositoryHealth } from "@/lib/git/repository";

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
} from "./types";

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
