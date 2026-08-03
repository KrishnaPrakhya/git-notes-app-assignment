import { RepositoryBusyError } from "@/lib/git/lock";
import { undoDelete } from "@/lib/notes/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { commit?: unknown };
    if (typeof body.commit !== "string") return Response.json({ error: "A delete commit is required." }, { status: 400 });
    return Response.json(await undoDelete(body.commit));
  } catch (error) {
    if (error instanceof RepositoryBusyError) return Response.json({ error: error.message }, { status: 423 });
    return Response.json({ error: error instanceof Error ? error.message : "The deletion could not be undone." }, { status: 500 });
  }
}
