import {
  NoteConflictError,
  readNote,
  saveNote,
} from "@/lib/notes/repository";
import { InvalidNotePathError } from "@/lib/notes/paths";
import { RepositoryBusyError } from "@/lib/git/lock";
import type { SaveNoteInput } from "@/lib/notes/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const notePath = new URL(request.url).searchParams.get("path");
  if (!notePath) {
    return Response.json({ error: "A note path is required." }, { status: 400 });
  }

  try {
    return Response.json(await readNote(notePath));
  } catch (error) {
    if (error instanceof InvalidNotePathError) {
      return Response.json({ error: error.message }, { status: 400 });
    }

    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return Response.json({ error: "That note no longer exists." }, { status: 404 });
    }

    console.error("Failed to read note", error);
    return Response.json({ error: "The note could not be read." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const body = (await request.json()) as Partial<SaveNoteInput>;
    if (
      typeof body.path !== "string" ||
      typeof body.content !== "string" ||
      typeof body.expectedRevision !== "string" ||
      (body.summary !== undefined && typeof body.summary !== "string")
    ) {
      return Response.json(
        { error: "Path, content, and expectedRevision are required." },
        { status: 400 },
      );
    }

    return Response.json(
      await saveNote({
        path: body.path,
        content: body.content,
        expectedRevision: body.expectedRevision,
        summary: body.summary,
      }),
    );
  } catch (error) {
    if (error instanceof NoteConflictError) {
      return Response.json(
        { error: error.message, conflict: { latest: error.latest } },
        { status: 409 },
      );
    }

    if (error instanceof InvalidNotePathError) {
      return Response.json({ error: error.message }, { status: 400 });
    }

    if (error instanceof RepositoryBusyError) {
      return Response.json({ error: error.message }, { status: 423 });
    }

    console.error("Failed to save note", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "The note could not be saved." },
      { status: 500 },
    );
  }
}
