# Decisions

## When a change becomes a Git commit

Typing is saved locally after a 450 ms pause and immediately when the tab becomes hidden or closes. The safety rail distinguishes “Drafting,” “Draft saved locally,” “Saving to Git,” and the resulting commit. Git is touched only when the user explicitly chooses **Save to Git**, creates, moves, deletes, or restores a note. Save accepts an optional human description, while structural actions generate readable subjects and structured trailers automatically.

This keeps `git log` meaningful and still protects a laptop-close scenario. The compromise is that uncommitted drafts live in browser storage: they do not follow the user to another browser or device and can be lost if site data is cleared. Drafts are keyed by tab so two open tabs do not silently overwrite each other’s local recovery copy.

## What counts as a note

I treat regular files under `notes/` with `.md`, `.markdown`, `.mdx`, `.txt`, or `.org` extensions, case-insensitively, as notes. Discovery recursively includes dot-prefixed directories and skips symlinks and unrelated repository files. This explicit rule includes all 36 fixture notes without accidentally treating the SVG asset or repository metadata as editable notes.

A title comes from a non-empty `title:` field only when YAML frontmatter starts on the first line. Otherwise it is the filename without its extension. That intentionally means the Org `#+TITLE` is not an index title: the existing index establishes filename fallback as the collection’s rule for that file. The index is regenerated from disk, sorted by canonical repository path, and written in the same commit as every note-set or title change.

Read mode renders `.md` and `.markdown` with GitHub-flavored Markdown while leaving raw HTML disabled. Normal relative note links navigate inside the app, and relative images are served only after canonicalization and confinement to `assets/`. `.mdx`, `.txt`, and `.org` use a lossless preformatted view: executing MDX or interpreting Org would either create a security boundary or quietly hide source content, both worse than showing the whole file. Edit mode always exposes the exact source for every supported type.

## Concurrent editing

Opening a note returns a SHA-256 revision of its exact content. A save must present that revision. Inside a repository-wide filesystem lock, the server rereads the note and rejects a stale revision with HTTP `409` and the latest content. A `BroadcastChannel` warns another same-browser tab as soon as a save succeeds, but the server check remains authoritative. The conflict dialog keeps the draft visible beside the latest version and offers three explicit decisions: keep editing, discard the draft, or knowingly save it as the newest version.

The same lock serializes index-changing actions across local Node processes. It does not protect against a separate program that ignores the lock and edits a file in the small interval after validation. Dirty-worktree checks catch normal external changes before an operation, but this is not distributed collaboration or a replacement for filesystem-level coordination across machines.

## Moves and deletes

Moves are planned before execution. The app rewrites only link destination ranges rather than reserializing entire documents, uses `git mv`, updates incoming wiki links, and recalculates relative links originating in the moved note—including the fixture’s asset link. Ambiguous wiki targets are not guessed. The current rewriter deliberately supports the link forms in this repository rather than claiming full CommonMark/MDX parsing.

Delete is a real `git rm`, not a hidden trash folder. Its preview identifies incoming references and locally referenced assets. Confirming converts incoming links to readable plain text, removes assets only when no remaining note references them, regenerates the index, and commits the whole cleanup. Immediate undo uses `git revert`, so recovery is itself visible history. To avoid unsafe reverts after unrelated work, one-click undo is available only while the deletion is the current notes commit.

## What I skipped

I prioritized the four data-safety rules and the saving/conflict/delete moments over search, mobile behavior, remote Git operations, full MDX/Org rendering, or a broad automated test suite. Verification focused on real end-to-end mutations of the provided clone because path encoding, Git rename behavior, index consistency, and asset restoration were the riskiest failures.

With another week I would first replace the focused link scanner with a position-preserving Markdown/MDX parser plus an ambiguity-resolution UI, then make wiki links navigable in Read mode. Next I would add a persistent “Recently deleted” view that safely restores older deletions after intervening commits, a three-way line merge for non-overlapping conflicts, and integration tests using disposable fixture repositories on both Windows and a case-sensitive filesystem.
