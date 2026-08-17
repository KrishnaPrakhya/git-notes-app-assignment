"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { NotePreview } from "@/components/note-preview";
import type {
  DeletePlan,
  MovePlan,
  NoteDocument,
  NoteSummary,
  NotesCatalog,
  StagedChange,
  StagedCommitResult,
} from "@/lib/notes/types";
import {
  clearActiveChangeSet,
  loadActiveChangeSet,
  saveActiveChangeSet,
  type StagedChangeSet,
} from "@/lib/staging/indexed-db";
import { planLinkRemoval, planLinkRewrites } from "@/lib/notes/links";
import { localImageTargets } from "@/lib/notes/links";

type TreeFolder = {
  name: string;
  path: string;
  folders: Map<string, TreeFolder>;
  notes: NoteSummary[];
};
type Theme = "light" | "dark";
type ViewMode = "read" | "edit";

const MIN_SIDEBAR_WIDTH = 240;
const MAX_SIDEBAR_WIDTH = 520;
const DEFAULT_SIDEBAR_WIDTH = 310;
const EMPTY_CHANGES: StagedChange[] = [];
const clampSidebarWidth = (width: number) =>
  Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));

function buildTree(notes: NoteSummary[]): TreeFolder {
  const root: TreeFolder = {
    name: "Notes",
    path: "notes",
    folders: new Map(),
    notes: [],
  };
  for (const note of notes) {
    const segments = note.path.split("/").slice(1, -1);
    let current = root;
    for (const segment of segments) {
      const folderPath = `${current.path}/${segment}`;
      if (!current.folders.has(segment)) {
        current.folders.set(segment, {
          name: segment,
          path: folderPath,
          folders: new Map(),
          notes: [],
        });
      }
      current = current.folders.get(segment)!;
    }
    current.notes.push(note);
  }
  return root;
}

function TreeBranch({
  folder,
  selectedPath,
  onSelect,
}: {
  folder: TreeFolder;
  selectedPath: string;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const folders = [...folder.folders.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  return (
    <div className="tree-branch">
      {folder.path !== "notes" && (
        <button
          className="folder-row"
          onClick={() => setOpen((value) => !value)}
        >
          <span className="chevron">{open ? "⌄" : "›"}</span>
          <span className="folder-icon">{open ? "▾" : "▸"}</span>
          <span>{folder.name}</span>
        </button>
      )}
      {(folder.path === "notes" || open) && (
        <div
          className={folder.path === "notes" ? "tree-root" : "tree-children"}
        >
          {folders.map((child) => (
            <TreeBranch
              key={child.path}
              folder={child}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
          {folder.notes.map((note) => (
            <button
              key={note.path}
              className={`note-row ${selectedPath === note.path ? "selected" : ""}`}
              onClick={() => onSelect(note.path)}
              title={note.path}
            >
              <span className="note-glyph">◇</span>
              <span className="note-label">{note.title}</span>
              <span className="extension">{note.extension}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const shortSha = (sha: string | null) => sha?.slice(0, 7) ?? "";

function titleFromStagedContent(notePath: string, content: string): string {
  const lines = content.split(/\r?\n/);
  if (lines[0] === "---") {
    const closingFence = lines.indexOf("---", 1);
    for (const line of lines.slice(1, closingFence > 1 ? closingFence : 1)) {
      const title = /^title:\s*(.*?)\s*$/.exec(line)?.[1]?.trim();
      if (title) return title.replace(/^"|"$/g, "");
    }
  }
  const filename = notePath.split("/").at(-1) ?? notePath;
  return filename.replace(/\.[^.]+$/, "");
}

function noteFromChange(
  change: Extract<StagedChange, { kind: "upsert" }>,
): NoteSummary {
  const extension =
    `.${change.path.split(".").at(-1)?.toLowerCase()}` as NoteSummary["extension"];
  return {
    path: change.path,
    title: titleFromStagedContent(change.path, change.content),
    extension,
    directory: change.path.split("/").slice(0, -1).join("/"),
  };
}

function overlayNotes(
  baseNotes: NoteSummary[],
  changes: StagedChange[],
): NoteSummary[] {
  const byPath = new Map(baseNotes.map((note) => [note.path, note]));
  for (const change of changes) {
    if (change.kind === "asset-delete") continue;
    if (change.kind === "delete") {
      byPath.delete(change.originalPath);
      continue;
    }
    if (change.originalPath) byPath.delete(change.originalPath);
    byPath.set(change.path, noteFromChange(change));
  }
  return [...byPath.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
}

function changeIdentity(change: StagedChange): string {
  if (change.kind === "asset-delete") return `asset:${change.path}`;
  return change.kind === "delete"
    ? change.originalPath
    : (change.originalPath ?? `new:${change.path}`);
}

function stagedUpsertAt(
  changes: StagedChange[],
  notePath: string,
): Extract<StagedChange, { kind: "upsert" }> | undefined {
  return changes.find(
    (change): change is Extract<StagedChange, { kind: "upsert" }> =>
      change.kind === "upsert" && change.path === notePath,
  );
}

function rewriteAsStagedChange(
  edit: { path: string; content: string },
  changes: StagedChange[],
  virtualDocuments: NoteDocument[],
): Extract<StagedChange, { kind: "upsert" }> {
  const existing = stagedUpsertAt(changes, edit.path);
  return {
    kind: "upsert",
    originalPath: existing?.originalPath ?? (existing ? undefined : edit.path),
    path: edit.path,
    content: edit.content,
    expectedRevision:
      existing?.expectedRevision ??
      (existing
        ? undefined
        : virtualDocuments.find((note) => note.path === edit.path)?.revision),
  };
}

function mergeStagedChanges(
  existing: StagedChange[],
  ...incoming: StagedChange[]
): StagedChange[] {
  const next = [...existing];
  for (const change of incoming) {
    const identity = changeIdentity(change);
    const index = next.findIndex((item) => changeIdentity(item) === identity);
    if (index >= 0) {
      next[index] = change;
    } else {
      next.push(change);
    }
  }
  return next;
}

async function fetchNoteDocument(
  notePath: string,
): Promise<NoteDocument | null> {
  const response = await fetch(
    `/api/notes/content?path=${encodeURIComponent(notePath)}`,
    { cache: "no-store" },
  );
  const payload = (await response.json()) as NoteDocument & { error?: string };
  if (!response.ok) {
    if (response.status === 404) return null;
    throw new Error(payload.error || "The note could not be opened.");
  }
  return payload;
}

async function buildVirtualDocuments(
  baseNotes: NoteSummary[],
  changes: StagedChange[],
  current?: NoteDocument,
): Promise<NoteDocument[]> {
  const byPath = new Map<string, NoteDocument>();
  const loaded = await Promise.all(
    baseNotes.map(async (note) => {
      const document = await fetchNoteDocument(note.path);
      if (document) byPath.set(document.path, document);
    }),
  );
  void loaded;

  for (const change of changes) {
    if (change.kind === "asset-delete") continue;
    if (change.kind === "delete") {
      byPath.delete(change.originalPath);
      continue;
    }
    if (change.originalPath) byPath.delete(change.originalPath);
    const existing = byPath.get(change.path);
    byPath.set(change.path, {
      path: change.path,
      title: titleFromStagedContent(change.path, change.content),
      extension:
        `.${change.path.split(".").at(-1)?.toLowerCase()}` as NoteDocument["extension"],
      directory: change.path.split("/").slice(0, -1).join("/"),
      content: change.content,
      revision:
        change.expectedRevision ?? existing?.revision ?? "staged-new-note",
    });
  }

  if (current) {
    byPath.set(current.path, current);
  }

  return [...byPath.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
}

function initialNoteContent(notePath: string, title: string): string {
  const extension = notePath.split(".").at(-1)?.toLowerCase();
  if (extension === "org") return `#+TITLE: ${title}\n\n`;
  if (extension === "txt")
    return `${title}\n${"=".repeat(Math.max(3, title.length))}\n\n`;
  return `---\ntitle: ${JSON.stringify(title)}\ncreated: ${new Date().toISOString()}\n---\n\n# ${title}\n\n`;
}

type DiffLineKind = "unchanged" | "removed" | "added";

type StagedDiffPreview = {
  previousPath: string;
  currentPath: string;
  previousContent: string;
  currentContent: string;
  diffLines: Array<{ kind: DiffLineKind; text: string }>;
};

function isSelectedStagedChange(
  change: StagedChange,
  selectedPath: string,
): boolean {
  if (change.kind === "asset-delete") return false;
  if (change.kind === "delete") return change.originalPath === selectedPath;
  if (change.kind === "upsert") {
    return change.path === selectedPath || change.originalPath === selectedPath;
  }
  return false;
}

function buildDiffPreview(
  previousPath: string,
  currentPath: string,
  previousContent: string,
  currentContent: string,
): StagedDiffPreview {
  const previousLines = previousContent.split(/\r?\n/);
  const currentLines = currentContent.split(/\r?\n/);
  const maxLen = Math.max(previousLines.length, currentLines.length);
  const diffLines: Array<{ kind: DiffLineKind; text: string }> = [];

  for (let index = 0; index < maxLen; index += 1) {
    const previousLine = previousLines[index];
    const currentLine = currentLines[index];

    if (previousLine === undefined && currentLine !== undefined) {
      diffLines.push({ kind: "added", text: `+ ${currentLine}` });
      continue;
    }

    if (currentLine === undefined && previousLine !== undefined) {
      diffLines.push({ kind: "removed", text: `- ${previousLine}` });
      continue;
    }

    if (previousLine === currentLine) {
      diffLines.push({ kind: "unchanged", text: `  ${previousLine}` });
    } else {
      diffLines.push({ kind: "removed", text: `- ${previousLine}` });
      diffLines.push({ kind: "added", text: `+ ${currentLine}` });
    }
  }

  return {
    previousPath,
    currentPath,
    previousContent,
    currentContent,
    diffLines,
  };
}

export function NotesWorkspace({
  initialCatalog,
}: {
  initialCatalog: NotesCatalog;
}) {
  const [committedNotes, setCommittedNotes] = useState(initialCatalog.notes);
  const [changeSet, setChangeSet] = useState<StagedChangeSet | null>(null);
  const [stagingReady, setStagingReady] = useState(false);
  const [commitState, setCommitState] = useState<
    "idle" | "committing" | "error"
  >("idle");
  const [repositoryHead, setRepositoryHead] = useState(
    initialCatalog.repository.head,
  );
  const [selectedPath, setSelectedPath] = useState(
    initialCatalog.notes.find((note) => note.path === "notes/index.md")?.path ??
      initialCatalog.notes[0]?.path ??
      "",
  );
  const [document, setDocument] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState("");
  const [summary, setSummary] = useState("");
  const [state, setState] = useState<
    "loading" | "safe" | "draft" | "saving" | "conflict" | "error"
  >("loading");
  const [message, setMessage] = useState("");
  const [lastCommit, setLastCommit] = useState<string | null>(null);
  const [conflict, setConflict] = useState<NoteDocument | null>(null);
  const [remoteUpdate, setRemoteUpdate] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [movePath, setMovePath] = useState("");
  const [movePlan, setMovePlan] = useState<MovePlan | null>(null);
  const [moveError, setMoveError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createPath, setCreatePath] = useState("notes/untitled.md");
  const [createTitle, setCreateTitle] = useState("Untitled note");
  const [createError, setCreateError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePlan, setDeletePlan] = useState<DeletePlan | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [diffPreview, setDiffPreview] = useState<StagedDiffPreview | null>(
    null,
  );
  const [theme, setTheme] = useState<Theme | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("read");
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const resizeStart = useRef({ pointerX: 0, width: DEFAULT_SIDEBAR_WIDTH });
  const changes = changeSet?.changes ?? EMPTY_CHANGES;
  const notes = useMemo(
    () => overlayNotes(committedNotes, changes),
    [changes, committedNotes],
  );
  const tree = useMemo(() => buildTree(notes), [notes]);

  const persistChangeSet = useCallback(
    async (nextChanges: StagedChange[]) => {
      const next: StagedChangeSet = {
        id: "active",
        version: 1,
        baseHead: changeSet?.baseHead ?? repositoryHead,
        changes: nextChanges,
        updatedAt: Date.now(),
      };
      await saveActiveChangeSet(next);
      setChangeSet(next);
    },
    [changeSet?.baseHead, repositoryHead],
  );

  const stageChange = useCallback(
    async (change: StagedChange) => {
      const previous = changeSet?.changes ?? [];
      const identity = changeIdentity(change);
      const existing = previous.find(
        (item) => changeIdentity(item) === identity,
      );
      const next = previous.filter((item) => item !== existing);
      // Creating then deleting before Commit is a net no-op.
      if (
        change.kind === "delete" &&
        existing?.kind === "upsert" &&
        !existing.originalPath
      ) {
        await persistChangeSet(next);
        return;
      }
      await persistChangeSet([...next, change]);
    },
    [changeSet?.changes, persistChangeSet],
  );

  useEffect(() => {
    let active = true;
    void loadActiveChangeSet()
      .then((stored) => {
        if (active) setChangeSet(stored);
      })
      .catch(() => {
        if (active)
          setMessage("Staged changes could not be opened from IndexedDB.");
      })
      .finally(() => {
        if (active) setStagingReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const storedTheme = localStorage.getItem("notes-app:theme");
      const nextTheme: Theme =
        storedTheme === "light" || storedTheme === "dark"
          ? storedTheme
          : window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light";
      const storedWidth = Number(
        localStorage.getItem("notes-app:sidebar-width"),
      );

      setTheme(nextTheme);
      window.document.documentElement.dataset.theme = nextTheme;
      if (Number.isFinite(storedWidth) && storedWidth > 0) {
        setSidebarWidth(clampSidebarWidth(storedWidth));
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(
    () => () => window.document.body.classList.remove("resizing-sidebar"),
    [],
  );

  const toggleTheme = () => {
    const nextTheme: Theme = theme === "dark" ? "light" : "dark";
    setTheme(nextTheme);
    window.document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem("notes-app:theme", nextTheme);
  };

  const saveSidebarWidth = (width: number) => {
    const nextWidth = clampSidebarWidth(width);
    setSidebarWidth(nextWidth);
    localStorage.setItem("notes-app:sidebar-width", String(nextWidth));
  };

  const loadNote = useCallback(
    async (notePath: string) => {
      if (!notePath || !stagingReady) return;
      setState("loading");
      setMessage("");
      setRemoteUpdate(false);
      setConflict(null);
      const staged = changes.find(
        (change): change is Extract<StagedChange, { kind: "upsert" }> =>
          change.kind === "upsert" && change.path === notePath,
      );
      if (staged) {
        const committed = staged.originalPath
          ? committedNotes.find((note) => note.path === staged.originalPath)
          : undefined;
        const summary = noteFromChange(staged);
        const virtualDocument: NoteDocument = {
          ...summary,
          content: staged.content,
          revision: staged.expectedRevision ?? "staged-new-note",
          directory: summary.directory,
          extension: committed?.extension ?? summary.extension,
        };
        setDocument(virtualDocument);
        setContent(virtualDocument.content);
        setState("safe");
        setMessage("Showing the staged version. Git has not been changed.");
        return;
      }
      try {
        const response = await fetch(
          `/api/notes/content?path=${encodeURIComponent(notePath)}`,
          { cache: "no-store" },
        );
        const payload = (await response.json()) as NoteDocument & {
          error?: string;
        };
        if (!response.ok)
          throw new Error(payload.error || "The note could not be opened.");
        setDocument(payload);
        setContent(payload.content);
        setState("safe");
      } catch (error) {
        setState("error");
        setMessage(
          error instanceof Error
            ? error.message
            : "The note could not be opened.",
        );
      }
    },
    [changes, committedNotes, stagingReady],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadNote(selectedPath), 0);
    return () => window.clearTimeout(timer);
  }, [loadNote, selectedPath]);

  useEffect(() => {
    let active = true;
    async function loadDiffPreview() {
      if (!selectedPath || !stagingReady) {
        setDiffPreview(null);
        return;
      }

      const stagedChange = changes.find((change) =>
        isSelectedStagedChange(change, selectedPath),
      );

      if (!stagedChange || stagedChange.kind === "asset-delete") {
        setDiffPreview(null);
        return;
      }

      const previousPath =
        stagedChange.kind === "delete"
          ? stagedChange.originalPath
          : (stagedChange.originalPath ?? selectedPath);
      const currentPath =
        stagedChange.kind === "delete"
          ? stagedChange.originalPath
          : stagedChange.path;

      let previousContent = "";
      if (stagedChange.kind === "delete") {
        const committed = await fetchNoteDocument(
          stagedChange.originalPath,
        ).catch(() => null);
        previousContent = committed?.content ?? "";
      } else if (stagedChange.originalPath) {
        const committed = await fetchNoteDocument(
          stagedChange.originalPath,
        ).catch(() => null);
        previousContent = committed?.content ?? "";
      }

      const currentContent =
        stagedChange.kind === "delete"
          ? ""
          : stagedChange.kind === "upsert"
            ? stagedChange.content
            : "";

      if (!active) return;
      setDiffPreview(
        buildDiffPreview(
          previousPath,
          currentPath,
          previousContent,
          currentContent,
        ),
      );
    }

    void loadDiffPreview();
    return () => {
      active = false;
    };
  }, [changes, selectedPath, stagingReady]);

  useEffect(() => {
    if (!document || !stagingReady || content === document.content) return;
    const existing = changes.find(
      (change): change is Extract<StagedChange, { kind: "upsert" }> =>
        change.kind === "upsert" && change.path === document.path,
    );
    const stageCurrentContent = () =>
      stageChange({
        kind: "upsert",
        originalPath:
          existing?.originalPath ??
          (committedNotes.some((note) => note.path === document.path)
            ? document.path
            : undefined),
        path: document.path,
        content,
        expectedRevision:
          existing?.expectedRevision ??
          (committedNotes.some((note) => note.path === document.path)
            ? document.revision
            : undefined),
      }).then(() => setMessage("Change staged locally in IndexedDB."));
    const timer = window.setTimeout(() => void stageCurrentContent(), 450);
    const onVisibilityChange = () => {
      if (window.document.visibilityState === "hidden")
        void stageCurrentContent();
    };
    window.document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      window.document.removeEventListener(
        "visibilitychange",
        onVisibilityChange,
      );
    };
  }, [changes, committedNotes, content, document, stageChange, stagingReady]);

  const showConflictComparison = (latest: NoteDocument) => {
    setConflict(latest);
    setRemoteUpdate(true);
    setState("conflict");
    setMessage("A newer version exists. Your version has not been changed.");
  };

  const reviewLatestVersion = async () => {
    if (!document) return;
    setMessage("Loading the latest version for comparison…");
    try {
      const response = await fetch(
        `/api/notes/content?path=${encodeURIComponent(document.path)}`,
        { cache: "no-store" },
      );
      const latest = (await response.json()) as NoteDocument & {
        error?: string;
      };
      if (!response.ok)
        throw new Error(
          latest.error || "The latest version could not be opened.",
        );
      if (latest.revision === document.revision) {
        setRemoteUpdate(false);
        setMessage("This tab already has the latest saved version.");
        return;
      }
      showConflictComparison(latest);
    } catch (error) {
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "The latest version could not be opened.",
      );
    }
  };

  const commitStagedChanges = async () => {
    if (!changeSet || changes.length === 0) return;
    setCommitState("committing");
    setMessage("Applying staged changes to Git…");
    try {
      const response = await fetch("/api/notes/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseHead: changeSet.baseHead,
          changes,
          summary,
        }),
      });
      const payload = (await response.json()) as StagedCommitResult & {
        error?: string;
        conflict?: { latest: NoteDocument };
      };
      if (response.status === 409 && payload.conflict) {
        showConflictComparison(payload.conflict.latest);
        setCommitState("error");
        return;
      }
      if (!response.ok)
        throw new Error(
          payload.error || "The staged changes could not be committed.",
        );
      await clearActiveChangeSet();
      setChangeSet(null);
      setCommittedNotes(payload.catalog.notes);
      setLastCommit(payload.commit);
      setRepositoryHead(payload.catalog.repository.head);
      setSummary("");
      setConflict(null);
      setRemoteUpdate(false);
      setState("safe");
      setCommitState("idle");
      setMessage(
        payload.commit
          ? `Committed ${changes.length} staged change${changes.length === 1 ? "" : "s"} in ${shortSha(payload.commit)}.`
          : "There was no net change to commit.",
      );
    } catch (error) {
      setCommitState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "The staged changes could not be committed.",
      );
    }
  };

  const discardStagedChanges = async () => {
    await clearActiveChangeSet();
    setChangeSet(null);
    setConflict(null);
    setRemoteUpdate(false);
    const response = await fetch("/api/notes", { cache: "no-store" });
    const catalog = (await response.json()) as NotesCatalog & {
      error?: string;
    };
    if (!response.ok)
      throw new Error(
        catalog.error || "The committed notes could not be reloaded.",
      );
    setCommittedNotes(catalog.notes);
    setRepositoryHead(catalog.repository.head);
    setSelectedPath(
      catalog.notes.find((note) => note.path === "notes/index.md")?.path ??
        catalog.notes[0]?.path ??
        "",
    );
    setMessage(
      "Discarded staged changes and restored the committed repository view.",
    );
  };

  const openMove = () => {
    if (!document) return;
    setMovePath(document.path);
    setMovePlan(null);
    setMoveError("");
    setMoveOpen(true);
  };

  const requestMove = async (preview: boolean) => {
    if (!document) return;
    setMoveError("");
    try {
      if (
        !movePath.startsWith("notes/") ||
        !/\.(md|markdown|mdx|txt|org)$/i.test(movePath)
      ) {
        throw new Error("Choose a canonical note path inside notes/.");
      }
      if (
        movePath !== document.path &&
        notes.some((note) => note.path === movePath)
      ) {
        throw new Error("A note already exists at that path.");
      }
      const virtualDocuments = await buildVirtualDocuments(
        committedNotes,
        changes,
        { ...document, content },
      );
      const edits = planLinkRewrites(virtualDocuments, document.path, movePath);
      const plan = {
        path: document.path,
        newPath: movePath,
        affectedFiles: edits.map(({ path: editPath, rewrites }) => ({
          path: editPath,
          rewrites,
        })),
        totalRewrites: edits.reduce((sum, edit) => sum + edit.rewrites, 0),
      };
      if (preview) {
        setMovePlan(plan);
        return;
      }
      const existing = stagedUpsertAt(changes, document.path);
      const movedNoteRewrite = edits.find((edit) => edit.path === movePath);
      const remainingChanges = existing
        ? changes.filter((change) => change !== existing)
        : changes;
      const nextChanges = mergeStagedChanges(
        remainingChanges,
        {
          kind: "upsert",
          originalPath:
            existing?.originalPath ?? (existing ? undefined : document.path),
          expectedRevision:
            existing?.expectedRevision ??
            (existing ? undefined : document.revision),
          path: movePath,
          content: movedNoteRewrite?.content ?? content,
        },
        ...edits
          .filter((edit) => edit.path !== movePath)
          .map((edit) =>
            rewriteAsStagedChange(edit, remainingChanges, virtualDocuments),
          ),
      );
      await persistChangeSet(nextChanges);
      setMoveOpen(false);
      setMovePlan(null);
      setSelectedPath(movePath);
      setMessage("Move staged locally. Git has not been changed.");
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : "The move failed.");
    }
  };

  const createNewNote = async () => {
    setCreateError("");
    try {
      if (
        !createPath.startsWith("notes/") ||
        !/\.(md|markdown|mdx|txt|org)$/i.test(createPath)
      )
        throw new Error("Choose a canonical note path inside notes/.");
      if (notes.some((note) => note.path === createPath))
        throw new Error("A note already exists at that path.");
      const title = createTitle.trim();
      if (!title) throw new Error("A title is required.");
      const change: Extract<StagedChange, { kind: "upsert" }> = {
        kind: "upsert",
        path: createPath,
        content: initialNoteContent(createPath, title),
      };
      await stageChange(change);
      setCreateOpen(false);
      setSelectedPath(createPath);
      setViewMode("edit");
      setMessage("New note staged locally. Git has not been changed.");
    } catch (error) {
      setCreateError(
        error instanceof Error ? error.message : "Creation failed.",
      );
    }
  };

  const requestDelete = async (preview: boolean) => {
    if (!document) return;
    setDeleteError("");
    try {
      const virtualDocuments = await buildVirtualDocuments(
        committedNotes,
        changes,
        { ...document, content },
      );
      const targetDoc = virtualDocuments.find(
        (note) => note.path === document.path,
      );
      if (!targetDoc) {
        throw new Error(
          "The note could not be found in the current virtual view.",
        );
      }
      const edits = planLinkRemoval(virtualDocuments, document.path);
      const otherAssetReferences = new Set(
        virtualDocuments
          .filter((note) => note.path !== document.path)
          .flatMap((note) => localImageTargets(note)),
      );
      const orphanAssets = localImageTargets(targetDoc).filter(
        (asset) => !otherAssetReferences.has(asset),
      );
      const plan = {
        path: document.path,
        title: document.title,
        affectedFiles: edits.map(({ path: editPath, rewrites }) => ({
          path: editPath,
          rewrites,
        })),
        orphanAssets,
        totalRewrites: edits.reduce((sum, edit) => sum + edit.rewrites, 0),
      };
      if (preview) {
        setDeletePlan(plan);
        return;
      }
      const remaining = notes.filter((note) => note.path !== document.path);
      const existing = stagedUpsertAt(changes, document.path);
      const isStagedOnlyCreate = Boolean(existing && !existing.originalPath);
      const remainingChanges = isStagedOnlyCreate
        ? changes.filter((change) => change !== existing)
        : changes;
      const assetChanges: StagedChange[] = isStagedOnlyCreate
        ? []
        : orphanAssets.map((asset) => ({
            kind: "asset-delete" as const,
            path: asset,
          }));
      const nextChanges = mergeStagedChanges(
        remainingChanges,
        ...(isStagedOnlyCreate
          ? []
          : [
              {
                kind: "delete" as const,
                originalPath: existing?.originalPath ?? document.path,
                expectedRevision:
                  existing?.expectedRevision ?? document.revision,
              },
            ]),
        ...edits.map((edit) =>
          rewriteAsStagedChange(edit, remainingChanges, virtualDocuments),
        ),
        ...assetChanges,
      );
      await persistChangeSet(nextChanges);
      setDeleteOpen(false);
      setDeletePlan(null);
      setSelectedPath(
        remaining.find((note) => note.path === "notes/index.md")?.path ??
          remaining[0]?.path ??
          "",
      );
      setMessage("Deletion staged locally. Git has not been changed.");
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Deletion failed.",
      );
    }
  };

  const isDirty = Boolean(document && content !== document.content);
  const stateLabel =
    state === "loading"
      ? "Opening…"
      : state === "saving"
        ? "Saving to Git…"
        : state === "conflict"
          ? "Conflict—draft safe"
          : state === "error"
            ? "Needs attention"
            : isDirty
              ? "Staging…"
              : changes.length > 0
                ? `${changes.length} change${changes.length === 1 ? "" : "s"} pending`
                : lastCommit
                  ? `Saved · ${shortSha(lastCommit)}`
                  : "Saved in Git";

  return (
    <main className="workspace-shell">
      <aside className="sidebar" style={{ width: sidebarWidth }}>
        <div className="brand-row">
          <div className="brand-mark">N</div>
          <div>
            <div className="brand-name">Northstar Notes</div>
            <div className="repo-name">Git-backed workspace</div>
          </div>
          <button
            className="theme-toggle"
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
          </button>
        </div>
        <div className="library-heading">
          <span>Library</span>
          <button
            className="new-note-button"
            onClick={() => {
              setCreateOpen(true);
              setCreateError("");
            }}
          >
            + New note
          </button>
          <span>{notes.length} notes</span>
        </div>
        <nav className="tree" aria-label="Notes tree">
          <TreeBranch
            folder={tree}
            selectedPath={selectedPath}
            onSelect={setSelectedPath}
          />
        </nav>
        <section className="staged-panel" aria-live="polite">
          <div className="staged-heading">
            <div>
              <span>Staged changes</span>
              <strong>
                {stagingReady ? `${changes.length} pending` : "Loading…"}
              </strong>
            </div>
            {changes.length > 0 && (
              <span className="pending-badge">{changes.length}</span>
            )}
          </div>
          {changes.length > 0 ? (
            <>
              <ul className="staged-list">
                {changes.map((change) => (
                  <li key={changeIdentity(change)}>
                    <span className={`change-kind ${change.kind}`}>
                      {change.kind === "asset-delete"
                        ? "Asset removed"
                        : change.kind === "delete"
                          ? "Deleted"
                          : change.originalPath
                            ? change.path === change.originalPath
                              ? "Edited"
                              : "Moved"
                            : "Created"}
                    </span>
                    <small>
                      {change.kind === "delete"
                        ? change.originalPath
                        : change.path}
                    </small>
                  </li>
                ))}
              </ul>
              <div className="staged-actions">
                <button
                  className="secondary-button"
                  onClick={() => void discardStagedChanges()}
                  disabled={commitState === "committing"}
                >
                  Discard
                </button>
                <button
                  className="save-button"
                  onClick={() => void commitStagedChanges()}
                  disabled={isDirty || commitState === "committing"}
                >
                  {commitState === "committing" ? "Committing…" : "Commit all"}
                </button>
              </div>
            </>
          ) : (
            <p>Changes stay on this device until you commit them.</p>
          )}
        </section>
        <div
          className={`repo-health ${initialCatalog.repository.clean ? "healthy" : "warning"}`}
        >
          <span className="health-dot" />
          <div>
            <strong>
              {initialCatalog.repository.clean
                ? "Repository clean"
                : "External changes found"}
            </strong>
            <small>
              {initialCatalog.repository.branch} · {shortSha(repositoryHead)} ·
              index {notes.length}/{notes.length}
            </small>
          </div>
        </div>
      </aside>
      <div
        className={`sidebar-resizer ${isResizingSidebar ? "active" : ""}`}
        style={{ left: sidebarWidth - 4 }}
        role="separator"
        aria-label="Resize notes library"
        aria-orientation="vertical"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          resizeStart.current = {
            pointerX: event.clientX,
            width: sidebarWidth,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          window.document.body.classList.add("resizing-sidebar");
          setIsResizingSidebar(true);
        }}
        onPointerMove={(event) => {
          if (!isResizingSidebar) return;
          setSidebarWidth(
            clampSidebarWidth(
              resizeStart.current.width +
                event.clientX -
                resizeStart.current.pointerX,
            ),
          );
        }}
        onPointerUp={(event) => {
          if (!isResizingSidebar) return;
          saveSidebarWidth(
            resizeStart.current.width +
              event.clientX -
              resizeStart.current.pointerX,
          );
          window.document.body.classList.remove("resizing-sidebar");
          setIsResizingSidebar(false);
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          saveSidebarWidth(sidebarWidth);
          window.document.body.classList.remove("resizing-sidebar");
          setIsResizingSidebar(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            saveSidebarWidth(sidebarWidth - 16);
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            saveSidebarWidth(sidebarWidth + 16);
          }
          if (event.key === "Home") {
            event.preventDefault();
            saveSidebarWidth(MIN_SIDEBAR_WIDTH);
          }
          if (event.key === "End") {
            event.preventDefault();
            saveSidebarWidth(MAX_SIDEBAR_WIDTH);
          }
        }}
      />

      <section className="editor-shell">
        <header className="editor-header">
          <div className="title-block">
            <div className="breadcrumbs">
              {document?.path.split("/").slice(0, -1).join("  /  ")}
            </div>
            <h1>{document?.title ?? "Opening note…"}</h1>
          </div>
          <div className="save-actions">
            <div className="view-toggle" role="group" aria-label="Note view">
              <button
                type="button"
                className={viewMode === "read" ? "active" : ""}
                aria-pressed={viewMode === "read"}
                onClick={() => setViewMode("read")}
              >
                Read
              </button>
              <button
                type="button"
                className={viewMode === "edit" ? "active" : ""}
                aria-pressed={viewMode === "edit"}
                onClick={() => setViewMode("edit")}
              >
                Edit
              </button>
            </div>
            <button
              className="secondary-button"
              disabled={!document || isDirty}
              onClick={openMove}
              title={
                isDirty
                  ? "Wait for this edit to finish staging"
                  : "Rename or move this note"
              }
            >
              Move
            </button>
            <button
              className="secondary-button danger-text"
              disabled={!document || isDirty}
              onClick={() => {
                setDeleteOpen(true);
                setDeletePlan(null);
                setDeleteError("");
              }}
            >
              Delete
            </button>
            <label className="summary-field">
              <span>Commit summary</span>
              <input
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="What changed? (optional)"
                maxLength={120}
              />
            </label>
            <button
              className="save-button"
              disabled={
                changes.length === 0 || isDirty || commitState === "committing"
              }
              onClick={() => void commitStagedChanges()}
            >
              {commitState === "committing"
                ? "Committing…"
                : `Commit ${changes.length || ""} change${changes.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </header>
        {(remoteUpdate || state === "error") && (
          <div
            className={`notice ${state === "error" ? "notice-error" : "notice-warning"}`}
          >
            <span>{message}</span>
            {remoteUpdate && !conflict && (
              <button onClick={() => void reviewLatestVersion()}>
                Compare versions
              </button>
            )}
          </div>
        )}
        <div
          className={`editor-area ${viewMode === "read" ? "preview-mode" : "edit-mode"}`}
        >
          {viewMode === "read" && document ? (
            <NotePreview
              content={content}
              extension={document.extension}
              notePath={document.path}
              notes={notes}
              onOpenNote={setSelectedPath}
            />
          ) : (
            <textarea
              aria-label="Note content"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setState("draft");
                setMessage("Staging change in IndexedDB…");
              }}
              disabled={!document || state === "loading"}
              spellCheck
            />
          )}
        </div>

        {diffPreview && (
          <div className="diff-card" aria-live="polite">
            <div className="diff-header">
              <div>
                <span className="eyebrow">Staged diff</span>
                <strong>{diffPreview.currentPath}</strong>
              </div>
              <span className="diff-path">
                {diffPreview.previousPath} → {diffPreview.currentPath}
              </span>
            </div>
            <div className="diff-body">
              <div className="diff-pane">
                <h3>Previous</h3>
                <pre>{diffPreview.previousContent || "(new file)"}</pre>
              </div>
              <div className="diff-pane diff-pane-current">
                <h3>Current</h3>
                <pre>{diffPreview.currentContent || "(deleted)"}</pre>
              </div>
              <div className="diff-pane diff-pane-output">
                <h3>Git-style diff</h3>
                <pre>
                  {diffPreview.diffLines.map((line, index) => (
                    <span
                      key={`${line.kind}-${index}`}
                      className={`diff-line ${line.kind}`}
                    >
                      {line.text}
                    </span>
                  ))}
                </pre>
              </div>
            </div>
          </div>
        )}

        <footer className={`safety-rail state-${state}`}>
          <div className="safety-state">
            <span className="status-dot" />
            <strong>{stateLabel}</strong>
          </div>
          <span className="safety-message">
            {message || "Changes are staged locally until you commit them."}
          </span>
          <span className="file-kind">{document?.extension ?? ""}</span>
        </footer>
      </section>

      {conflict && document && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="conflict-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="conflict-title"
          >
            <div className="conflict-heading">
              <div>
                <span className="eyebrow">Save paused</span>
                <h2 id="conflict-title">Another version was saved first</h2>
                <p>
                  Nothing has been overwritten. Compare both versions, then
                  choose what should happen.
                </p>
              </div>
              <span className="safe-badge">Your draft is safe</span>
            </div>
            <div className="compare-grid">
              <article>
                <h3>Your draft</h3>
                <pre>{content}</pre>
              </article>
              <article>
                <h3>Latest saved version</h3>
                <pre>{conflict.content}</pre>
              </article>
            </div>
            <div className="conflict-actions">
              <button
                className="secondary-button"
                onClick={() => setConflict(null)}
              >
                Keep editing my draft
              </button>
              <button
                className="secondary-button danger-text"
                onClick={() => void discardStagedChanges()}
              >
                Discard staged changes
              </button>
              <button
                className="save-button"
                onClick={() => void commitStagedChanges()}
              >
                Commit staged changes
              </button>
            </div>
          </section>
        </div>
      )}

      {moveOpen && document && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="move-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="move-title"
          >
            <span className="eyebrow">Staged operation</span>
            <h2 id="move-title">Rename or move this note</h2>
            <p>
              This rename is held locally and shown in the tree before it is
              written to Git.
            </p>
            <label className="path-field">
              <span>New repository path</span>
              <input
                value={movePath}
                onChange={(event) => {
                  setMovePath(event.target.value);
                  setMovePlan(null);
                }}
              />
            </label>
            {moveError && <div className="inline-error">{moveError}</div>}
            {movePlan && (
              <div className="impact-card">
                <strong>Impact preview</strong>
                <span>1 note will move</span>
                <span>Git remains unchanged until Commit all</span>
                {movePlan.affectedFiles.map((file) => (
                  <small key={file.path}>
                    {file.path} · {file.rewrites} rewrite
                    {file.rewrites === 1 ? "" : "s"}
                  </small>
                ))}
              </div>
            )}
            <div className="conflict-actions">
              <button
                className="secondary-button"
                onClick={() => setMoveOpen(false)}
              >
                Cancel
              </button>
              {movePlan ? (
                <button
                  className="save-button"
                  onClick={() => void requestMove(false)}
                >
                  Stage move
                </button>
              ) : (
                <button
                  className="save-button"
                  onClick={() => void requestMove(true)}
                >
                  Review staged move
                </button>
              )}
            </div>
          </section>
        </div>
      )}
      {createOpen && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="move-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-title"
          >
            <span className="eyebrow">New staged note</span>
            <h2 id="create-title">Create a note</h2>
            <p>
              The note is visible immediately, but Git is untouched until Commit
              all.
            </p>
            <label className="path-field">
              <span>Title</span>
              <input
                value={createTitle}
                onChange={(event) => setCreateTitle(event.target.value)}
              />
            </label>
            <label className="path-field second-field">
              <span>Repository path</span>
              <input
                value={createPath}
                onChange={(event) => setCreatePath(event.target.value)}
              />
            </label>
            {createError && <div className="inline-error">{createError}</div>}
            <div className="conflict-actions">
              <button
                className="secondary-button"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </button>
              <button
                className="save-button"
                onClick={() => void createNewNote()}
              >
                Stage note
              </button>
            </div>
          </section>
        </div>
      )}
      {deleteOpen && document && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="move-dialog delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
          >
            <span className="eyebrow danger-text">Destructive operation</span>
            <h2 id="delete-title">Delete “{document.title}”?</h2>
            <p>
              The note will disappear from the staged view. Git remains
              unchanged until Commit all.
            </p>
            {deleteError && <div className="inline-error">{deleteError}</div>}
            {deletePlan && (
              <div className="impact-card delete-impact">
                <strong>Staged deletion</strong>
                <span>The note disappears from the virtual tree now.</span>
                <span>The index is regenerated only when you commit.</span>
                {deletePlan.orphanAssets.map((asset) => (
                  <small key={asset}>{asset}</small>
                ))}
              </div>
            )}
            <div className="conflict-actions">
              <button
                className="secondary-button"
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </button>
              {deletePlan ? (
                <button
                  className="delete-button"
                  onClick={() => void requestDelete(false)}
                >
                  Stage deletion
                </button>
              ) : (
                <button
                  className="delete-button"
                  onClick={() => void requestDelete(true)}
                >
                  Review staged deletion
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
