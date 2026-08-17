import type { NoteDocument, NoteSummary, StagedChange } from "@/lib/notes/types";

const DATABASE_NAME = "northstar-notes";
const ACTIVE_CHANGESET = "active";
const DATABASE_VERSION = 2;

const STORE_NAMES = {
  changeSets: "changesets",
  changes: "changes",
  snapshots: "snapshots",
} as const;

export type StagedChangeSet = {
  id: typeof ACTIVE_CHANGESET;
  version: 1 | 2;
  baseHead: string;
  changes: StagedChange[];
  updatedAt: number;
};

export type SnapshotRecord = {
  id: string;
  baseHead: string;
  notes: Record<string, NoteDocument>;
  updatedAt: number;
};

export type ChangeRecord = {
  id: string;
  changesetId: typeof ACTIVE_CHANGESET;
  change: StagedChange;
  updatedAt: number;
};

const inMemoryStageCache = new Map<string, StagedChange>();

function changeIdentity(change: StagedChange): string {
  if (change.kind === "asset-delete") return `asset:${change.path}`;
  return change.kind === "delete" ? change.originalPath : change.originalPath ?? `new:${change.path}`;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB could not be opened."));
    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains(STORE_NAMES.changeSets)) {
        database.createObjectStore(STORE_NAMES.changeSets, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(STORE_NAMES.changes)) {
        const store = database.createObjectStore(STORE_NAMES.changes, { keyPath: "id" });
        store.createIndex("changesetId", "changesetId", { unique: false });
      }
      if (!database.objectStoreNames.contains(STORE_NAMES.snapshots)) {
        database.createObjectStore(STORE_NAMES.snapshots, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
  });
}

export async function loadActiveChangeSet(): Promise<StagedChangeSet | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAMES.changeSets, "readonly");
    const request = transaction.objectStore(STORE_NAMES.changeSets).get(ACTIVE_CHANGESET);

    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error("The staged change set could not be read."));
    };

    request.onsuccess = () => {
      const changeSet = request.result as StagedChangeSet | undefined;
      if (!changeSet) {
        inMemoryStageCache.clear();
        database.close();
        resolve(null);
        return;
      }

      inMemoryStageCache.clear();
      for (const change of changeSet.changes) {
        inMemoryStageCache.set(changeIdentity(change), change);
      }

      database.close();
      resolve(changeSet);
    };
  });
}

export async function saveActiveChangeSet(changeSet: StagedChangeSet): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(
      [STORE_NAMES.changeSets, STORE_NAMES.changes],
      "readwrite",
    );
    const changesStore = transaction.objectStore(STORE_NAMES.changes);
    const changeSetsStore = transaction.objectStore(STORE_NAMES.changeSets);

    changesStore.clear();
    for (const change of changeSet.changes) {
      const record: ChangeRecord = {
        id: `${ACTIVE_CHANGESET}:${changeIdentity(change)}`,
        changesetId: ACTIVE_CHANGESET,
        change,
        updatedAt: changeSet.updatedAt,
      };
      changesStore.put(record);
    }
    changeSetsStore.put(changeSet);

    transaction.oncomplete = () => {
      inMemoryStageCache.clear();
      for (const change of changeSet.changes) {
        inMemoryStageCache.set(changeIdentity(change), change);
      }
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error ?? new Error("The staged change set could not be saved."));
    };
  });
}

export async function clearActiveChangeSet(): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(
      [STORE_NAMES.changeSets, STORE_NAMES.changes, STORE_NAMES.snapshots],
      "readwrite",
    );
    transaction.objectStore(STORE_NAMES.changeSets).delete(ACTIVE_CHANGESET);
    transaction.objectStore(STORE_NAMES.changes).clear();
    transaction.objectStore(STORE_NAMES.snapshots).clear();

    transaction.oncomplete = () => {
      inMemoryStageCache.clear();
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error ?? new Error("The staged change set could not be cleared."));
    };
  });
}

export async function loadChangeRecords(): Promise<StagedChange[]> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAMES.changes, "readonly");
    const request = transaction.objectStore(STORE_NAMES.changes).getAll();

    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error("The staged change records could not be loaded."));
    };

    request.onsuccess = () => {
      const next = (request.result as ChangeRecord[])
        .filter((record) => record.changesetId === ACTIVE_CHANGESET)
        .map((record) => record.change);
      inMemoryStageCache.clear();
      for (const change of next) {
        inMemoryStageCache.set(changeIdentity(change), change);
      }
      database.close();
      resolve(next);
    };
  });
}

export async function saveSnapshot(baseHead: string, notes: Record<string, NoteDocument>): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAMES.snapshots, "readwrite");
    const request = transaction.objectStore(STORE_NAMES.snapshots).put({
      id: `${ACTIVE_CHANGESET}:${baseHead}`,
      baseHead,
      notes,
      updatedAt: Date.now(),
    });

    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error("The staged snapshot could not be saved."));
    };
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error ?? new Error("The staged snapshot transaction failed."));
    };
  });
}

export async function loadSnapshot(baseHead: string): Promise<Record<string, NoteDocument> | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAMES.snapshots, "readonly");
    const request = transaction.objectStore(STORE_NAMES.snapshots).get(`${ACTIVE_CHANGESET}:${baseHead}`);

    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error("The staged snapshot could not be loaded."));
    };

    request.onsuccess = () => {
      const snapshot = request.result as SnapshotRecord | undefined;
      database.close();
      resolve(snapshot?.notes ?? null);
    };
  });
}

export function getPendingChanges(): StagedChange[] {
  return [...inMemoryStageCache.values()];
}

export function getVisibleNotes(baseNotes: NoteSummary[], changes: StagedChange[]): NoteSummary[] {
  const byPath = new Map(baseNotes.map((note) => [note.path, note]));

  for (const change of changes) {
    if (change.kind === "asset-delete") continue;
    if (change.kind === "delete") {
      byPath.delete(change.originalPath);
      continue;
    }
    if (change.originalPath) byPath.delete(change.originalPath);
    byPath.set(change.path, {
      path: change.path,
      title: change.content.split(/\r?\n/)[0]?.replace(/^#\s*/, "") || change.path.split("/").at(-1) || change.path,
      extension: `.${change.path.split(".").at(-1)?.toLowerCase()}` as NoteSummary["extension"],
      directory: change.path.split("/").slice(0, -1).join("/"),
    });
  }

  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export function getVirtualNote(
  notePath: string,
  changeSet: StagedChangeSet | null,
): StagedChange | undefined {
  if (!changeSet) return undefined;

  return changeSet.changes.find((change) => {
    if (change.kind === "asset-delete") return false;
    if (change.kind === "delete") return change.originalPath === notePath;
    return change.path === notePath || change.originalPath === notePath;
  });
}
