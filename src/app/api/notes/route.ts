import { createNote, getNotesCatalog } from "@/lib/notes/repository";
import { InvalidNotePathError } from "@/lib/notes/paths";
import { RepositoryBusyError } from "@/lib/git/lock";
import type { CreateNoteInput } from "@/lib/notes/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getNotesCatalog());
  } catch (error) {
    console.error("Failed to load notes catalog", error);
    return Response.json(
      { error: "The notes repository could not be read." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<CreateNoteInput>;
    if (typeof body.path !== "string" || typeof body.title !== "string") return Response.json({ error: "Path and title are required." }, { status: 400 });
    return Response.json(await createNote({ path: body.path, title: body.title }), { status: 201 });
  } catch (error) {
    if (error instanceof InvalidNotePathError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof RepositoryBusyError) return Response.json({ error: error.message }, { status: 423 });
    return Response.json({ error: error instanceof Error ? error.message : "The note could not be created." }, { status: 500 });
  }
}
