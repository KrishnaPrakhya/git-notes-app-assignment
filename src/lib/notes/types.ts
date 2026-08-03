export const NOTE_EXTENSIONS = [
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".org",
] as const;

export type NoteExtension = (typeof NOTE_EXTENSIONS)[number];

export type NoteIndexEntry = {
  path: string;
  title: string;
};

export type NoteSummary = NoteIndexEntry & {
  extension: NoteExtension;
  directory: string;
};

export type NoteDocument = NoteSummary & {
  content: string;
  revision: string;
};

export type IndexHealth = {
  consistent: boolean;
  discoveredCount: number;
  indexedCount: number;
  differences: string[];
};

export type RepositoryHealth = {
  branch: string;
  head: string;
  clean: boolean;
  changes: string[];
};

export type NotesCatalog = {
  notes: NoteSummary[];
  index: IndexHealth;
  repository: RepositoryHealth;
};

export type SaveNoteInput = {
  path: string;
  content: string;
  expectedRevision: string;
  summary?: string;
};

export type SaveNoteResult = {
  note: NoteDocument;
  commit: string | null;
  unchanged: boolean;
};

export type MoveNoteInput = {
  path: string;
  newPath: string;
  expectedRevision: string;
};

export type MovePlan = {
  path: string;
  newPath: string;
  affectedFiles: Array<{ path: string; rewrites: number }>;
  totalRewrites: number;
};

export type MoveNoteResult = MovePlan & {
  note: NoteDocument;
  commit: string;
};

export type CreateNoteInput = { path: string; title: string };
export type CreateNoteResult = { note: NoteDocument; commit: string };
export type DeleteNoteInput = { path: string; expectedRevision: string };
export type DeletePlan = {
  path: string;
  title: string;
  affectedFiles: Array<{ path: string; rewrites: number }>;
  orphanAssets: string[];
  totalRewrites: number;
};
export type DeleteNoteResult = DeletePlan & { commit: string };
export type UndoResult = { commit: string; restoredPath: string };
