"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { NotePreview } from "@/components/note-preview";
import type { CreateNoteResult, DeleteNoteResult, DeletePlan, MoveNoteResult, MovePlan, NoteDocument, NoteSummary, NotesCatalog, SaveNoteResult, UndoResult } from "@/lib/notes/types";

type TreeFolder = { name: string; path: string; folders: Map<string, TreeFolder>; notes: NoteSummary[] };
type SavedMessage = { type: "note-saved"; path: string; revision: string; commit: string; sender: string };
type Draft = { content: string; baseRevision: string; updatedAt: number };
type Theme = "light" | "dark";
type ViewMode = "read" | "edit";

const MIN_SIDEBAR_WIDTH = 240;
const MAX_SIDEBAR_WIDTH = 520;
const DEFAULT_SIDEBAR_WIDTH = 310;
const clampSidebarWidth = (width: number) => Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));

function buildTree(notes: NoteSummary[]): TreeFolder {
  const root: TreeFolder = { name: "Notes", path: "notes", folders: new Map(), notes: [] };
  for (const note of notes) {
    const segments = note.path.split("/").slice(1, -1);
    let current = root;
    for (const segment of segments) {
      const folderPath = `${current.path}/${segment}`;
      if (!current.folders.has(segment)) {
        current.folders.set(segment, { name: segment, path: folderPath, folders: new Map(), notes: [] });
      }
      current = current.folders.get(segment)!;
    }
    current.notes.push(note);
  }
  return root;
}

function TreeBranch({ folder, selectedPath, onSelect }: { folder: TreeFolder; selectedPath: string; onSelect: (path: string) => void }) {
  const [open, setOpen] = useState(true);
  const folders = [...folder.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="tree-branch">
      {folder.path !== "notes" && (
        <button className="folder-row" onClick={() => setOpen((value) => !value)}>
          <span className="chevron">{open ? "⌄" : "›"}</span><span className="folder-icon">{open ? "▾" : "▸"}</span><span>{folder.name}</span>
        </button>
      )}
      {(folder.path === "notes" || open) && (
        <div className={folder.path === "notes" ? "tree-root" : "tree-children"}>
          {folders.map((child) => <TreeBranch key={child.path} folder={child} selectedPath={selectedPath} onSelect={onSelect} />)}
          {folder.notes.map((note) => (
            <button key={note.path} className={`note-row ${selectedPath === note.path ? "selected" : ""}`} onClick={() => onSelect(note.path)} title={note.path}>
              <span className="note-glyph">◇</span><span className="note-label">{note.title}</span><span className="extension">{note.extension}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const shortSha = (sha: string | null) => sha?.slice(0, 7) ?? "";

export function NotesWorkspace({ initialCatalog }: { initialCatalog: NotesCatalog }) {
  const [notes, setNotes] = useState(initialCatalog.notes);
  const [repositoryHead, setRepositoryHead] = useState(initialCatalog.repository.head);
  const [selectedPath, setSelectedPath] = useState(initialCatalog.notes.find((note) => note.path === "notes/index.md")?.path ?? initialCatalog.notes[0]?.path ?? "");
  const [document, setDocument] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState("");
  const [summary, setSummary] = useState("");
  const [tabId] = useState(() => {
    if (typeof window === "undefined") return "server";
    let id = sessionStorage.getItem("notes-app-tab-id");
    if (!id) { id = crypto.randomUUID(); sessionStorage.setItem("notes-app-tab-id", id); }
    return id;
  });
  const [state, setState] = useState<"loading" | "safe" | "draft" | "saving" | "conflict" | "error">("loading");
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
  const [undo, setUndo] = useState<{ commit: string; title: string } | null>(null);
  const [theme, setTheme] = useState<Theme | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("read");
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const resizeStart = useRef({ pointerX: 0, width: DEFAULT_SIDEBAR_WIDTH });
  const tree = useMemo(() => buildTree(notes), [notes]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const storedTheme = localStorage.getItem("notes-app:theme");
      const nextTheme: Theme = storedTheme === "light" || storedTheme === "dark"
        ? storedTheme
        : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      const storedWidth = Number(localStorage.getItem("notes-app:sidebar-width"));

      setTheme(nextTheme);
      window.document.documentElement.dataset.theme = nextTheme;
      if (Number.isFinite(storedWidth) && storedWidth > 0) {
        setSidebarWidth(clampSidebarWidth(storedWidth));
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => () => window.document.body.classList.remove("resizing-sidebar"), []);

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

  const draftKey = useCallback((notePath: string) => `notes-app:draft:${notePath}:${tabId}`, [tabId]);

  const loadNote = useCallback(async (notePath: string) => {
    if (!notePath || !tabId) return;
    setState("loading"); setMessage(""); setRemoteUpdate(false); setConflict(null);
    try {
      const response = await fetch(`/api/notes/content?path=${encodeURIComponent(notePath)}`, { cache: "no-store" });
      const payload = (await response.json()) as NoteDocument & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The note could not be opened.");
      setDocument(payload);
      const stored = localStorage.getItem(draftKey(notePath));
      if (stored) {
        const draft = JSON.parse(stored) as Draft;
        if (draft.content !== payload.content) {
          setContent(draft.content); setState("draft");
          setMessage(draft.baseRevision === payload.revision ? "Recovered this tab’s local draft." : "Recovered a draft based on an older saved version.");
          setRemoteUpdate(draft.baseRevision !== payload.revision); return;
        }
      }
      setContent(payload.content); setState("safe");
    } catch (error) {
      setState("error"); setMessage(error instanceof Error ? error.message : "The note could not be opened.");
    }
  }, [draftKey, tabId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadNote(selectedPath), 0);
    return () => window.clearTimeout(timer);
  }, [loadNote, selectedPath]);

  useEffect(() => {
    if (!document || !tabId || content === document.content) return;
    const timer = window.setTimeout(() => {
      localStorage.setItem(draftKey(document.path), JSON.stringify({ content, baseRevision: document.revision, updatedAt: Date.now() } satisfies Draft));
      setMessage("Draft saved on this device.");
    }, 450);
    return () => window.clearTimeout(timer);
  }, [content, document, draftKey, tabId]);

  useEffect(() => {
    if (!document || content === document.content) return;
    const persistImmediately = () => localStorage.setItem(
      draftKey(document.path),
      JSON.stringify({ content, baseRevision: document.revision, updatedAt: Date.now() } satisfies Draft),
    );
    const onVisibilityChange = () => { if (window.document.visibilityState === "hidden") persistImmediately(); };
    window.addEventListener("beforeunload", persistImmediately);
    window.document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", persistImmediately);
      window.document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [content, document, draftKey]);

  useEffect(() => {
    const channel = new BroadcastChannel("notes-app-saves");
    channel.onmessage = (event: MessageEvent<SavedMessage>) => {
      if (event.data.type === "note-saved" && event.data.sender !== tabId && event.data.path === document?.path && event.data.revision !== document.revision) {
        setRemoteUpdate(true); setMessage("Another tab saved a newer version. Your draft is still safe.");
      }
    };
    return () => channel.close();
  }, [document, tabId]);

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
      const response = await fetch(`/api/notes/content?path=${encodeURIComponent(document.path)}`, { cache: "no-store" });
      const latest = (await response.json()) as NoteDocument & { error?: string };
      if (!response.ok) throw new Error(latest.error || "The latest version could not be opened.");
      if (latest.revision === document.revision) {
        setRemoteUpdate(false);
        setMessage("This tab already has the latest saved version.");
        return;
      }
      showConflictComparison(latest);
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "The latest version could not be opened.");
    }
  };

  const saveWithRevision = async (expectedRevision: string) => {
    if (!document) return;
    setState("saving"); setMessage("Creating a Git commit…");
    try {
      const response = await fetch("/api/notes/content", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: document.path, content, expectedRevision, summary }) });
      const payload = (await response.json()) as SaveNoteResult & { error?: string; conflict?: { latest: NoteDocument } };
      if (response.status === 409 && payload.conflict) {
        showConflictComparison(payload.conflict.latest); return;
      }
      if (!response.ok) throw new Error(payload.error || "The note could not be saved.");
      setDocument(payload.note); setContent(payload.note.content);
      setNotes((current) => current.map((note) => note.path === payload.note.path ? { ...note, title: payload.note.title } : note));
      localStorage.removeItem(draftKey(payload.note.path));
      setLastCommit(payload.commit); setSummary(""); setConflict(null); setRemoteUpdate(false); setState("safe");
      if (payload.commit) { setRepositoryHead(payload.commit); setUndo(null); }
      setMessage(payload.unchanged ? "Already saved—no commit was needed." : `Saved to Git in ${shortSha(payload.commit)}.`);
      if (payload.commit) {
        const channel = new BroadcastChannel("notes-app-saves");
        channel.postMessage({ type: "note-saved", path: payload.note.path, revision: payload.note.revision, commit: payload.commit, sender: tabId } satisfies SavedMessage); channel.close();
      }
    } catch (error) {
      setState("error"); setMessage(error instanceof Error ? error.message : "The note could not be saved.");
    }
  };

  const discardDraftAndLoadLatest = () => {
    if (!conflict || !document) return;
    localStorage.removeItem(draftKey(document.path)); setDocument(conflict); setContent(conflict.content); setConflict(null); setRemoteUpdate(false); setState("safe");
    setMessage("Loaded the latest saved version. Your previous draft was discarded.");
  };

  const openMove = () => {
    if (!document) return;
    setMovePath(document.path); setMovePlan(null); setMoveError(""); setMoveOpen(true);
  };

  const requestMove = async (preview: boolean) => {
    if (!document) return;
    setMoveError("");
    try {
      const response = await fetch("/api/notes/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: document.path, newPath: movePath, expectedRevision: document.revision, preview }) });
      const payload = (await response.json()) as (MovePlan | MoveNoteResult) & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The move could not be planned.");
      if (preview) { setMovePlan(payload); return; }
      const result = payload as MoveNoteResult;
      setNotes((current) => current.map((note) => note.path === document.path ? result.note : note));
      localStorage.removeItem(draftKey(document.path));
      setDocument(result.note); setContent(result.note.content); setSelectedPath(result.note.path); setLastCommit(result.commit); setMoveOpen(false); setMovePlan(null);
      setRepositoryHead(result.commit); setUndo(null);
      setMessage(`Moved safely in ${shortSha(result.commit)}; ${result.totalRewrites} link${result.totalRewrites === 1 ? "" : "s"} updated.`);
    } catch (error) { setMoveError(error instanceof Error ? error.message : "The move failed."); }
  };

  const createNewNote = async () => {
    setCreateError("");
    try {
      const response = await fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: createPath, title: createTitle }) });
      const payload = (await response.json()) as CreateNoteResult & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The note could not be created.");
      setNotes((current) => [...current, payload.note].sort((a, b) => a.path.localeCompare(b.path)));
      setCreateOpen(false); setDocument(payload.note); setContent(payload.note.content); setSelectedPath(payload.note.path); setLastCommit(payload.commit);
      setViewMode("edit");
      setRepositoryHead(payload.commit); setUndo(null);
      setMessage(`Created and committed in ${shortSha(payload.commit)}.`);
    } catch (error) { setCreateError(error instanceof Error ? error.message : "Creation failed."); }
  };

  const requestDelete = async (preview: boolean) => {
    if (!document) return;
    setDeleteError("");
    try {
      const response = await fetch("/api/notes/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: document.path, expectedRevision: document.revision, preview }) });
      const payload = (await response.json()) as (DeletePlan | DeleteNoteResult) & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The note could not be deleted.");
      if (preview) { setDeletePlan(payload); return; }
      const result = payload as DeleteNoteResult;
      const remaining = notes.filter((note) => note.path !== document.path);
      localStorage.removeItem(draftKey(document.path));
      setNotes(remaining); setDeleteOpen(false); setDeletePlan(null); setUndo({ commit: result.commit, title: result.title });
      setRepositoryHead(result.commit);
      setSelectedPath(remaining.find((note) => note.path === "notes/index.md")?.path ?? remaining[0]?.path ?? "");
    } catch (error) { setDeleteError(error instanceof Error ? error.message : "Deletion failed."); }
  };

  const undoDelete = async () => {
    if (!undo) return;
    try {
      const response = await fetch("/api/notes/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commit: undo.commit }) });
      const payload = (await response.json()) as UndoResult & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Undo failed.");
      const catalogResponse = await fetch("/api/notes", { cache: "no-store" });
      const catalog = (await catalogResponse.json()) as NotesCatalog;
      setNotes(catalog.notes); setSelectedPath(payload.restoredPath); setUndo(null); setLastCommit(payload.commit); setMessage(`Deletion undone in ${shortSha(payload.commit)}.`);
      setRepositoryHead(payload.commit);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Undo failed."); setState("error"); }
  };

  const isDirty = Boolean(document && content !== document.content);
  const stateLabel = state === "loading" ? "Opening…" : state === "saving" ? "Saving to Git…" : state === "conflict" ? "Conflict—draft safe" : state === "error" ? "Needs attention" : isDirty ? (message.startsWith("Saving draft") ? "Drafting…" : "Draft saved locally") : lastCommit ? `Saved · ${shortSha(lastCommit)}` : "Saved in Git";

  return (
    <main className="workspace-shell">
      <aside className="sidebar" style={{ width: sidebarWidth }}>
        <div className="brand-row"><div className="brand-mark">N</div><div><div className="brand-name">Northstar Notes</div><div className="repo-name">Git-backed workspace</div></div><button className="theme-toggle" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}><span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span></button></div>
        <div className="library-heading"><span>Library</span><button className="new-note-button" onClick={() => { setCreateOpen(true); setCreateError(""); }}>+ New note</button><span>{notes.length} notes</span></div>
        <nav className="tree" aria-label="Notes tree"><TreeBranch folder={tree} selectedPath={selectedPath} onSelect={setSelectedPath} /></nav>
        <div className={`repo-health ${initialCatalog.repository.clean ? "healthy" : "warning"}`}><span className="health-dot" /><div><strong>{initialCatalog.repository.clean ? "Repository clean" : "External changes found"}</strong><small>{initialCatalog.repository.branch} · {shortSha(repositoryHead)} · index {notes.length}/{notes.length}</small></div></div>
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
          resizeStart.current = { pointerX: event.clientX, width: sidebarWidth };
          event.currentTarget.setPointerCapture(event.pointerId);
          window.document.body.classList.add("resizing-sidebar");
          setIsResizingSidebar(true);
        }}
        onPointerMove={(event) => {
          if (!isResizingSidebar) return;
          setSidebarWidth(clampSidebarWidth(resizeStart.current.width + event.clientX - resizeStart.current.pointerX));
        }}
        onPointerUp={(event) => {
          if (!isResizingSidebar) return;
          saveSidebarWidth(resizeStart.current.width + event.clientX - resizeStart.current.pointerX);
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
          if (event.key === "ArrowLeft") { event.preventDefault(); saveSidebarWidth(sidebarWidth - 16); }
          if (event.key === "ArrowRight") { event.preventDefault(); saveSidebarWidth(sidebarWidth + 16); }
          if (event.key === "Home") { event.preventDefault(); saveSidebarWidth(MIN_SIDEBAR_WIDTH); }
          if (event.key === "End") { event.preventDefault(); saveSidebarWidth(MAX_SIDEBAR_WIDTH); }
        }}
      />

      <section className="editor-shell">
        <header className="editor-header">
          <div className="title-block"><div className="breadcrumbs">{document?.path.split("/").slice(0, -1).join("  /  ")}</div><h1>{document?.title ?? "Opening note…"}</h1></div>
          <div className="save-actions">
            <div className="view-toggle" role="group" aria-label="Note view">
              <button type="button" className={viewMode === "read" ? "active" : ""} aria-pressed={viewMode === "read"} onClick={() => setViewMode("read")}>Read</button>
              <button type="button" className={viewMode === "edit" ? "active" : ""} aria-pressed={viewMode === "edit"} onClick={() => setViewMode("edit")}>Edit</button>
            </div>
            <button className="secondary-button" disabled={!document || isDirty} onClick={openMove} title={isDirty ? "Save your draft before moving this note" : "Rename or move this note"}>Move</button>
            <button className="secondary-button danger-text" disabled={!document || isDirty} onClick={() => { setDeleteOpen(true); setDeletePlan(null); setDeleteError(""); }}>Delete</button>
            <label className="summary-field"><span>Commit note</span><input value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="What changed? (optional)" maxLength={120} /></label>
            <button className="save-button" disabled={!document || !isDirty || state === "saving"} onClick={() => document && void saveWithRevision(document.revision)}>{state === "saving" ? "Committing…" : "Save to Git"}</button>
          </div>
        </header>
        {(remoteUpdate || state === "error") && <div className={`notice ${state === "error" ? "notice-error" : "notice-warning"}`}><span>{message}</span>{remoteUpdate && !conflict && <button onClick={() => void reviewLatestVersion()}>Compare versions</button>}</div>}
        <div className={`editor-area ${viewMode === "read" ? "preview-mode" : "edit-mode"}`}>
          {viewMode === "read" && document
            ? <NotePreview content={content} extension={document.extension} notePath={document.path} notes={notes} onOpenNote={setSelectedPath} />
            : <textarea aria-label="Note content" value={content} onChange={(event) => { setContent(event.target.value); setState("draft"); setMessage("Saving draft on this device…"); }} disabled={!document || state === "loading"} spellCheck />}
        </div>
        <footer className={`safety-rail state-${state}`}><div className="safety-state"><span className="status-dot" /><strong>{stateLabel}</strong></div><span className="safety-message">{message || "Every explicit save becomes a meaningful commit."}</span><span className="file-kind">{document?.extension ?? ""}</span></footer>
      </section>

      {conflict && document && (
        <div className="modal-backdrop" role="presentation"><section className="conflict-dialog" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
          <div className="conflict-heading"><div><span className="eyebrow">Save paused</span><h2 id="conflict-title">Another version was saved first</h2><p>Nothing has been overwritten. Compare both versions, then choose what should happen.</p></div><span className="safe-badge">Your draft is safe</span></div>
          <div className="compare-grid"><article><h3>Your draft</h3><pre>{content}</pre></article><article><h3>Latest saved version</h3><pre>{conflict.content}</pre></article></div>
          <div className="conflict-actions"><button className="secondary-button" onClick={() => setConflict(null)}>Keep editing my draft</button><button className="secondary-button danger-text" onClick={discardDraftAndLoadLatest}>Discard mine & load latest</button><button className="save-button" onClick={() => void saveWithRevision(conflict.revision)}>Save my draft as newest</button></div>
        </section></div>
      )}

      {moveOpen && document && (
        <div className="modal-backdrop" role="presentation"><section className="move-dialog" role="dialog" aria-modal="true" aria-labelledby="move-title">
          <span className="eyebrow">Link-safe operation</span><h2 id="move-title">Rename or move this note</h2><p>The app will preview every note and asset link that needs to change before touching Git.</p>
          <label className="path-field"><span>New repository path</span><input value={movePath} onChange={(event) => { setMovePath(event.target.value); setMovePlan(null); }} /></label>
          {moveError && <div className="inline-error">{moveError}</div>}
          {movePlan && <div className="impact-card"><strong>Impact preview</strong><span>1 note will move</span><span>{movePlan.totalRewrites} link{movePlan.totalRewrites === 1 ? "" : "s"} in {movePlan.affectedFiles.length} file{movePlan.affectedFiles.length === 1 ? "" : "s"} will be rewritten</span><span>.noteindex.json will be regenerated</span>{movePlan.affectedFiles.map((file) => <small key={file.path}>{file.path} · {file.rewrites} rewrite{file.rewrites === 1 ? "" : "s"}</small>)}</div>}
          <div className="conflict-actions"><button className="secondary-button" onClick={() => setMoveOpen(false)}>Cancel</button>{movePlan ? <button className="save-button" onClick={() => void requestMove(false)}>Move & commit</button> : <button className="save-button" onClick={() => void requestMove(true)}>Preview impact</button>}</div>
        </section></div>
      )}
      {createOpen && <div className="modal-backdrop" role="presentation"><section className="move-dialog" role="dialog" aria-modal="true" aria-labelledby="create-title"><span className="eyebrow">New Git-backed note</span><h2 id="create-title">Create a note</h2><p>The note and its index entry will be committed together.</p><label className="path-field"><span>Title</span><input value={createTitle} onChange={(event) => setCreateTitle(event.target.value)} /></label><label className="path-field second-field"><span>Repository path</span><input value={createPath} onChange={(event) => setCreatePath(event.target.value)} /></label>{createError && <div className="inline-error">{createError}</div>}<div className="conflict-actions"><button className="secondary-button" onClick={() => setCreateOpen(false)}>Cancel</button><button className="save-button" onClick={() => void createNewNote()}>Create & commit</button></div></section></div>}
      {deleteOpen && document && <div className="modal-backdrop" role="presentation"><section className="move-dialog delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><span className="eyebrow danger-text">Destructive operation</span><h2 id="delete-title">Delete “{document.title}”?</h2><p>The note will be removed in Git. Undo will restore the note and every cleanup change in a new commit.</p>{deleteError && <div className="inline-error">{deleteError}</div>}{deletePlan && <div className="impact-card delete-impact"><strong>Cleanup preview</strong><span>{deletePlan.totalRewrites} incoming link{deletePlan.totalRewrites === 1 ? "" : "s"} will become plain text</span><span>{deletePlan.orphanAssets.length} orphan asset{deletePlan.orphanAssets.length === 1 ? "" : "s"} will be removed</span><span>.noteindex.json will be regenerated</span>{deletePlan.orphanAssets.map((asset) => <small key={asset}>{asset}</small>)}</div>}<div className="conflict-actions"><button className="secondary-button" onClick={() => setDeleteOpen(false)}>Cancel</button>{deletePlan ? <button className="delete-button" onClick={() => void requestDelete(false)}>Delete & commit</button> : <button className="delete-button" onClick={() => void requestDelete(true)}>Review cleanup</button>}</div></section></div>}
      {undo && <div className="undo-toast" aria-live="polite"><div><strong>“{undo.title}” deleted</strong><span>Git saved everything needed to restore it.</span></div><button className="undo-action" onClick={() => void undoDelete()}>Undo delete</button><button className="undo-dismiss" type="button" aria-label="Dismiss delete notification" title="Dismiss" onClick={() => setUndo(null)}>×</button></div>}
    </main>
  );
}
