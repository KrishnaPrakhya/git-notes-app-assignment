import { readNote } from "@/lib/notes/repository";
import { InvalidNotePathError } from "@/lib/notes/paths";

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

export async function PUT() {
  return Response.json(
    { error: "Edits are staged in IndexedDB and can only be written through Commit all." },
    { status: 410 },
  );
}
