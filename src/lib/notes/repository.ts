import "server-only";

import path from "node:path";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";

import { runGit } from "@/lib/git/command";
import { withRepositoryLock } from "@/lib/git/lock";
import {
  assertCleanRepository,
  commitChangedPaths,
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
import { localImageTargets, planLinkRemoval, planLinkRewrites } from "./links";
import type {
  IndexHealth,
  NoteDocument,
  NoteIndexEntry,
  NoteSummary,
  NotesCatalog,
  SaveNoteInput,
  SaveNoteResult,
  MoveNoteInput,
  MoveNoteResult,
  MovePlan,
  CreateNoteInput,
  CreateNoteResult,
  DeleteNoteInput,
  DeleteNoteResult,
  DeletePlan,
  UndoResult,
  StagedCommitInput,
  StagedCommitResult,
  StagedChange,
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

function toAbsoluteAssetPath(repoRoot: string, assetPath: string): string {
  if (
    !assetPath ||
    assetPath.includes("\0") ||
    assetPath.includes("\\") ||
    path.posix.isAbsolute(assetPath) ||
    !assetPath.startsWith("assets/") ||
    path.posix.normalize(assetPath) !== assetPath
  ) {
    throw new Error("Invalid asset path in staged deletion.");
  }
  const assetsRoot = path.resolve(repoRoot, "assets");
  const absolutePath = path.resolve(repoRoot, ...assetPath.split("/"));
  const relativePath = path.relative(assetsRoot, absolutePath);
  if (
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath === ".." ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error("The staged asset path escapes assets/.");
  }
  return absolutePath;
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

export function serializeIndex(entries: NoteIndexEntry[], original?: string): string {
  const sortedEntries = [...entries].sort((left, right) =>
    comparePaths(left.path, right.path),
  );
  const newline = original?.includes("\r\n") ? "\r\n" : "\n";
  const indentation = /(?:\r?\n)([ \t]+)\{/.exec(original ?? "")?.[1] ?? "  ";
  const trailingNewline = original === undefined
    ? newline
    : original.endsWith("\r\n")
      ? "\r\n"
      : original.endsWith("\n")
        ? "\n"
        : "";
  return `[${newline}${sortedEntries
    .map((entry) => `${indentation}${JSON.stringify(entry)}`)
    .join(`,${newline}`)}${newline}]${trailingNewline}`;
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
          originalIndex,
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

/**
 * Applies the browser's materialized changeset as one repository operation.
 * No Git or filesystem write happens before this function is called.
 */
export async function commitStagedChanges(
  input: StagedCommitInput,
): Promise<StagedCommitResult> {
  const repoRoot = await getNotesRepoRoot();
  if (!/^[0-9a-f]{40}$/i.test(input.baseHead)) {
    throw new Error("The staged changeset has no valid base revision.");
  }

  return withRepositoryLock(repoRoot, "commit-staged-changes", async () => {
    await assertCleanRepository(repoRoot);
    const head = (await runGit(repoRoot, ["rev-parse", "HEAD"])).stdout.trim();
    if (head !== input.baseHead) {
      throw new Error("The repository changed since these edits were staged. Discard or refresh the staged changes before committing.");
    }

    const changes = input.changes;
    const finalPaths = new Set<string>();
    const sourcePaths = new Set<string>();
    const originals = new Map<string, NoteDocument>();
    const assetOriginals = new Map<string, Buffer>();

    for (const change of changes) {
      if (change.kind === "upsert") {
        const destination = validateNotePath(change.path);
        if (finalPaths.has(destination)) throw new Error("Two staged changes target the same note path.");
        finalPaths.add(destination);
        if (change.originalPath) sourcePaths.add(validateNotePath(change.originalPath));
      } else if (change.kind === "delete") {
        sourcePaths.add(validateNotePath(change.originalPath));
      } else {
        const assetPath = toAbsoluteAssetPath(repoRoot, change.path);
        assetOriginals.set(change.path, await readFile(assetPath));
      }
    }

    for (const sourcePath of sourcePaths) {
      const original = await readNote(sourcePath);
      originals.set(sourcePath, original);
    }

    for (const change of changes) {
      if (change.kind === "asset-delete" || !change.originalPath) continue;
      const original = originals.get(change.originalPath)!;
      if (original.revision !== change.expectedRevision) {
        throw new NoteConflictError(original);
      }
    }

    // A destination may replace a path that is itself being moved/deleted, but
    // swapping two existing paths is deliberately rejected rather than risking
    // an overwrite in this first changeset implementation.
    for (const change of changes) {
      if (change.kind !== "upsert" || !change.originalPath || change.path === change.originalPath) continue;
      if (sourcePaths.has(change.path)) {
        throw new Error("Moving two existing notes into each other is not supported in one commit yet.");
      }
      await ensurePathAvailable(repoRoot, change.path);
    }

    if (changes.length === 0) {
      return { commit: null, catalog: await getNotesCatalog() };
    }

    const indexPath = path.join(repoRoot, ".noteindex.json");
    const originalIndex = await readFile(indexPath, "utf8");
    const removalPaths = changes.flatMap((change): string[] => {
      if (change.kind === "delete") return [change.originalPath];
      if (change.kind === "asset-delete") return [change.path];
      return change.originalPath && change.originalPath !== change.path
        ? [change.originalPath]
        : [];
    });
    const destinationPaths = changes
      .filter((change): change is Extract<StagedChange, { kind: "upsert" }> => change.kind === "upsert")
      .map((change) => change.path);
    const changedPaths = [...new Set([...removalPaths, ...destinationPaths, ".noteindex.json"] )];

    try {
      for (const removalPath of removalPaths) {
        const isAsset = removalPath.startsWith("assets/");
        await rm(
          isAsset
            ? toAbsoluteAssetPath(repoRoot, removalPath)
            : toAbsoluteNotePath(repoRoot, removalPath),
        );
      }
      for (const change of changes) {
        if (change.kind !== "upsert") continue;
        const absolutePath = toAbsoluteNotePath(repoRoot, change.path);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, change.content, "utf8");
      }

      const discovered = await discoverNotes();
      await writeFile(
        indexPath,
        serializeIndex(
          discovered.map(({ path: notePath, title }) => ({ path: notePath, title })),
          originalIndex,
        ),
        "utf8",
      );
      const summary = input.summary?.replace(/\s+/g, " ").trim().slice(0, 120);
      const commit = await commitChangedPaths(
        repoRoot,
        changedPaths,
        "Apply staged note changes",
        [
          ...(summary ? [summary, ""] : []),
          `Notes-App-Operation: staged-commit`,
          `Notes-App-Change-Count: ${changes.length}`,
        ],
      );
      return { commit, catalog: await getNotesCatalog() };
    } catch (error) {
      await writeFile(indexPath, originalIndex, "utf8").catch(() => undefined);
      for (const [sourcePath, original] of originals) {
        await mkdir(path.dirname(toAbsoluteNotePath(repoRoot, sourcePath)), { recursive: true });
        await writeFile(toAbsoluteNotePath(repoRoot, sourcePath), original.content, "utf8").catch(() => undefined);
      }
      for (const [assetPath, original] of assetOriginals) {
        const absolutePath = toAbsoluteAssetPath(repoRoot, assetPath);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, original).catch(() => undefined);
      }
      for (const destinationPath of destinationPaths) {
        if (!sourcePaths.has(destinationPath)) {
          await rm(toAbsoluteNotePath(repoRoot, destinationPath), { force: true }).catch(() => undefined);
        }
      }
      await runGit(repoRoot, ["restore", "--staged", "--", ...changedPaths]).catch(() => undefined);
      throw error;
    }
  });
}

async function ensurePathAvailable(repoRoot: string, notePath: string) {
  const absolutePath = toAbsoluteNotePath(repoRoot, notePath);
  try {
    await access(absolutePath);
    throw new Error("A note already exists at that path.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function buildMovePlan(input: MoveNoteInput): Promise<{ plan: MovePlan; edits: ReturnType<typeof planLinkRewrites> }> {
  const [current, notes] = await Promise.all([readNote(input.path), discoverNotes()]);
  if (current.revision !== input.expectedRevision) throw new NoteConflictError(current);
  const documents = await Promise.all(notes.map((note) => readNote(note.path)));
  const edits = planLinkRewrites(documents, input.path, input.newPath);
  return {
    plan: {
      path: input.path,
      newPath: input.newPath,
      affectedFiles: edits.map(({ path: editPath, rewrites }) => ({ path: editPath, rewrites })),
      totalRewrites: edits.reduce((sum, edit) => sum + edit.rewrites, 0),
    },
    edits,
  };
}

export async function previewMove(input: MoveNoteInput): Promise<MovePlan> {
  const repoRoot = await getNotesRepoRoot();
  validateNotePath(input.path); validateNotePath(input.newPath);
  if (input.path === input.newPath) throw new Error("Choose a different path.");
  await ensurePathAvailable(repoRoot, input.newPath);
  return (await buildMovePlan(input)).plan;
}

export async function moveNote(input: MoveNoteInput): Promise<MoveNoteResult> {
  const repoRoot = await getNotesRepoRoot();
  const oldPath = validateNotePath(input.path);
  const newPath = validateNotePath(input.newPath);
  return withRepositoryLock(repoRoot, `move:${oldPath}`, async () => {
    await assertCleanRepository(repoRoot);
    await ensurePathAvailable(repoRoot, newPath);
    const { plan, edits } = await buildMovePlan({ ...input, path: oldPath, newPath });
    const indexPath = path.join(repoRoot, ".noteindex.json");
    const originalIndex = await readFile(indexPath, "utf8");
    const originalEdits = await Promise.all(
      edits.map(async (edit) => {
        const originalPath = edit.path === newPath ? oldPath : edit.path;
        return { path: originalPath, content: await readFile(toAbsoluteNotePath(repoRoot, originalPath), "utf8") };
      }),
    );
    await mkdir(path.dirname(toAbsoluteNotePath(repoRoot, newPath)), { recursive: true });

    try {
      await runGit(repoRoot, ["mv", "--", oldPath, newPath]);
      for (const edit of edits) await writeFile(toAbsoluteNotePath(repoRoot, edit.path), edit.content, "utf8");
      const discovered = await discoverNotes();
      await writeFile(indexPath, serializeIndex(discovered.map(({ path: notePath, title }) => ({ path: notePath, title })), originalIndex), "utf8");
      const moved = await readNote(newPath);
      // git mv has already staged the removed path. Passing that missing path to
      // git add is an error on Windows, so stage only paths that still exist.
      const changedPaths = [newPath, ".noteindex.json", ...edits.map((edit) => edit.path)];
      const commit = await commitPaths(repoRoot, changedPaths, `Move note: ${moved.title}`, [
        `From: ${oldPath}`, `To: ${newPath}`, "", "Notes-App-Operation: move", `Notes-App-Path: ${newPath}`,
      ]);
      return { ...plan, note: moved, commit };
    } catch (error) {
      await writeFile(indexPath, originalIndex, "utf8");
      try {
        await access(toAbsoluteNotePath(repoRoot, newPath));
        await runGit(repoRoot, ["mv", "--", newPath, oldPath]);
      } catch {
        // The move may have failed before creating the destination.
      }
      for (const original of originalEdits) {
        await writeFile(toAbsoluteNotePath(repoRoot, original.path), original.content, "utf8");
      }
      await runGit(repoRoot, ["restore", "--staged", "--", ".noteindex.json", oldPath, ...originalEdits.map((item) => item.path)]).catch(() => undefined);
      throw error;
    }
  });
}

function initialNoteContent(notePath: string, title: string): string {
  const extension = getNoteExtension(notePath);
  if (extension === ".org") return `#+TITLE: ${title}\n\n`;
  if (extension === ".txt") return `${title}\n${"=".repeat(Math.max(3, title.length))}\n\n`;
  return `---\ntitle: ${JSON.stringify(title)}\ncreated: ${new Date().toISOString()}\n---\n\n# ${title}\n\n`;
}

export async function createNote(input: CreateNoteInput): Promise<CreateNoteResult> {
  const repoRoot = await getNotesRepoRoot();
  const notePath = validateNotePath(input.path);
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!title) throw new Error("A title is required.");

  return withRepositoryLock(repoRoot, `create:${notePath}`, async () => {
    await assertCleanRepository(repoRoot);
    await ensurePathAvailable(repoRoot, notePath);
    const absolutePath = toAbsoluteNotePath(repoRoot, notePath);
    const indexPath = path.join(repoRoot, ".noteindex.json");
    const originalIndex = await readFile(indexPath, "utf8");
    await mkdir(path.dirname(absolutePath), { recursive: true });

    try {
      await writeFile(absolutePath, initialNoteContent(notePath, title), { encoding: "utf8", flag: "wx" });
      const discovered = await discoverNotes();
      await writeFile(indexPath, serializeIndex(discovered.map(({ path: itemPath, title: itemTitle }) => ({ path: itemPath, title: itemTitle })), originalIndex), "utf8");
      const note = await readNote(notePath);
      const commit = await commitPaths(repoRoot, [notePath, ".noteindex.json"], `Create note: ${note.title}`, [
        "Notes-App-Operation: create", `Notes-App-Path: ${notePath}`,
      ]);
      return { note, commit };
    } catch (error) {
      await writeFile(indexPath, originalIndex, "utf8");
      await runGit(repoRoot, ["clean", "-f", "--", notePath]).catch(() => undefined);
      await runGit(repoRoot, ["restore", "--staged", "--", ".noteindex.json", notePath]).catch(() => undefined);
      throw error;
    }
  });
}

async function buildDeletePlan(input: DeleteNoteInput): Promise<{ plan: DeletePlan; edits: ReturnType<typeof planLinkRemoval> }> {
  const [target, notes] = await Promise.all([readNote(input.path), discoverNotes()]);
  if (target.revision !== input.expectedRevision) throw new NoteConflictError(target);
  const documents = await Promise.all(notes.map((note) => readNote(note.path)));
  const edits = planLinkRemoval(documents, target.path);
  const otherAssetReferences = new Set(documents.filter((note) => note.path !== target.path).flatMap(localImageTargets));
  const orphanAssets = localImageTargets(target).filter((asset) => !otherAssetReferences.has(asset));
  return {
    plan: {
      path: target.path,
      title: target.title,
      affectedFiles: edits.map(({ path: editPath, rewrites }) => ({ path: editPath, rewrites })),
      orphanAssets,
      totalRewrites: edits.reduce((sum, edit) => sum + edit.rewrites, 0),
    },
    edits,
  };
}

export async function previewDelete(input: DeleteNoteInput): Promise<DeletePlan> {
  validateNotePath(input.path);
  return (await buildDeletePlan(input)).plan;
}

export async function deleteNote(input: DeleteNoteInput): Promise<DeleteNoteResult> {
  const repoRoot = await getNotesRepoRoot();
  const notePath = validateNotePath(input.path);
  return withRepositoryLock(repoRoot, `delete:${notePath}`, async () => {
    await assertCleanRepository(repoRoot);
    const { plan, edits } = await buildDeletePlan({ ...input, path: notePath });
    const removalPaths = [notePath, ...plan.orphanAssets];
    try {
      await runGit(repoRoot, ["rm", "--", ...removalPaths]);
      for (const edit of edits) await writeFile(toAbsoluteNotePath(repoRoot, edit.path), edit.content, "utf8");
      const discovered = await discoverNotes();
      await writeFile(path.join(repoRoot, ".noteindex.json"), serializeIndex(discovered.map(({ path: itemPath, title }) => ({ path: itemPath, title }))), "utf8");
      const commit = await commitPaths(repoRoot, [".noteindex.json", ...edits.map((edit) => edit.path)], `Delete note: ${plan.title}`, [
        `${plan.totalRewrites} dependent link${plan.totalRewrites === 1 ? "" : "s"} cleaned.`,
        `${plan.orphanAssets.length} orphan asset${plan.orphanAssets.length === 1 ? "" : "s"} removed.`, "",
        "Notes-App-Operation: delete", `Notes-App-Path: ${notePath}`,
      ]);
      return { ...plan, commit };
    } catch (error) {
      await runGit(repoRoot, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ".noteindex.json", ...removalPaths, ...edits.map((edit) => edit.path)]).catch(() => undefined);
      throw error;
    }
  });
}

export async function undoDelete(deleteCommit: string): Promise<UndoResult> {
  const repoRoot = await getNotesRepoRoot();
  if (!/^[0-9a-f]{7,40}$/i.test(deleteCommit)) throw new Error("Invalid delete commit.");
  return withRepositoryLock(repoRoot, `undo:${deleteCommit}`, async () => {
    await assertCleanRepository(repoRoot);
    const [head, message] = await Promise.all([
      runGit(repoRoot, ["rev-parse", "HEAD"]),
      runGit(repoRoot, ["show", "-s", "--format=%B", deleteCommit]),
    ]);
    if (!head.stdout.trim().startsWith(deleteCommit) && head.stdout.trim() !== deleteCommit) throw new Error("Undo is available until another note operation is committed.");
    if (!message.stdout.includes("Notes-App-Operation: delete")) throw new Error("That commit is not an app deletion.");
    const restoredPath = /Notes-App-Path:\s*(.+)/.exec(message.stdout)?.[1]?.trim();
    if (!restoredPath) throw new Error("The deleted note path could not be recovered.");
    await runGit(repoRoot, ["revert", "--no-edit", deleteCommit]);
    const restoredHead = await runGit(repoRoot, ["rev-parse", "HEAD"]);
    return { commit: restoredHead.stdout.trim(), restoredPath };
  });
}
