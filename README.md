# Northstar Notes

A local web app for reading and changing a Git-backed notes collection. It is built with Next.js, React, TypeScript, and Node. Every explicit content operation becomes a meaningful commit in the separate notes repository.

## Run it

Prerequisites: Node.js 20.9 or newer, Git, and the assignment notes repository.

Keep the repositories next to each other:

```text
parent/
├── git-notes-app-assignment/
└── notes-interview/
```

Then run these two commands from the app repository:

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The sibling `../notes-interview` path is the default. If the notes clone lives elsewhere, copy `.env.example` to `.env.local` and set `NOTES_REPO_PATH` to its absolute or relative path.

## What is implemented

- A nested tree containing every supported note, including hidden folders, Unicode names, spaces, and non-`.md` extensions.
- A Read/Edit switch with safe Markdown and GFM rendering, internal note navigation, and repository-relative image display; text-like formats retain a lossless plain-text view.
- Editing with per-tab local draft persistence and explicit, meaningful Git saves.
- SHA-256 revision checks, early cross-tab notifications, and a comparison dialog when saves conflict.
- New-note creation with the note and `.noteindex.json` committed together.
- Rename/move impact previews, `git mv`, incoming wiki-link rewrites, and recalculated relative links from the moved note.
- Delete cleanup previews, backlink cleanup, orphan-asset removal, and immediate undo through `git revert`.
- Repository locking, dirty-worktree protection, canonical path validation, and Git execution without shell interpolation.

## Git behavior

The app never pushes or pulls. It operates only on the configured local notes clone and its current branch.

Typical history is intentionally readable:

```text
Update note: temp-debug-notes
Create note: Website Launch Checklist
Move note: Auth Redesign Kickoff
Delete note: Auth Redesign Kickoff
Revert "Delete note: Auth Redesign Kickoff"
```

Commit bodies include `Notes-App-Operation` and `Notes-App-Path` trailers. Optional save descriptions are included above those trailers.

## Verification performed

- Discovered all 36 original files and matched every original index title.
- Opened all 36, including the emoji path and hidden `.scratch` note.
- Confirmed traversal requests return `400`.
- Rendered the fixture SVG through an `assets/`-confined route and rejected traversal and non-image requests.
- Produced a real `409` from a stale save without overwriting its draft.
- Previewed wiki-link and relative-asset effects before moves.
- Verified a real move is detected as a 100% Git rename and survives `git log --follow`.
- Created a note, deleted a note plus its sole asset, and used undo to restore both.
- Rechecked the discovered/indexed counts and clean worktree after every operation.
- Ran `npm run lint` and `npm run build` after every feature slice.

The notes repository used for the final demonstration has 37 entries because the app was genuinely used to create a new note; all 36 original notes remain represented, with one intentionally moved.

See [DECISIONS.md](./DECISIONS.md) for product trade-offs and known limitations.

## Submission artifact

The verified, `main`-only [notes.bundle](./notes.bundle) contains the complete notes repository history produced while exercising the app.
