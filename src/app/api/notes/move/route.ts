import { RepositoryBusyError } from "@/lib/git/lock";
import { InvalidNotePathError } from "@/lib/notes/paths";
import { moveNote, NoteConflictError, previewMove } from "@/lib/notes/repository";
import type { MoveNoteInput } from "@/lib/notes/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<MoveNoteInput> & { preview?: boolean };
    if (typeof body.path !== "string" || typeof body.newPath !== "string" || typeof body.expectedRevision !== "string") {
      return Response.json({ error: "Current path, new path, and expectedRevision are required." }, { status: 400 });
    }
    const input = { path: body.path, newPath: body.newPath, expectedRevision: body.expectedRevision };
    return Response.json(body.preview ? await previewMove(input) : await moveNote(input));
  } catch (error) {
    if (error instanceof NoteConflictError) return Response.json({ error: error.message, conflict: { latest: error.latest } }, { status: 409 });
    if (error instanceof InvalidNotePathError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof RepositoryBusyError) return Response.json({ error: error.message }, { status: 423 });
    console.error("Failed to move note", error);
    return Response.json({ error: error instanceof Error ? error.message : "The note could not be moved." }, { status: 500 });
  }
}
